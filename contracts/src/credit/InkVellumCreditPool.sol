// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20, IERC20Metadata, ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {InkVellumTydroVault} from "../InkVellumTydroVault.sol";
import {TydroEscrow} from "./TydroEscrow.sol";

interface ISeatVault {
    function slash(address agent) external;
}

/// @title inkVellum Credit Pool
/// @notice Lends USDC for AI inference. UNAUDITED.
///
/// Every line is backed in full, before the first draw, by exactly one of:
///   Starter  the owner's 5 USDC bond, plus treasury reserve once raised to 25 USDC
///   Sponsor  one sponsor's locked pool shares
///   Tydro    the owner's InkVellumTydroVault shares, at 50% loan-to-value
///   Seat     treasury reserve, behind the owner's staked $VLM (see InkVellumSeatVault)
/// A default is charged to that backing alone, so a lender's share price never falls.
///
/// Lenders hold ERC-4626 shares. Bonds and the reserve sit in this contract but are not lender assets.
/// Withdrawals are limited to USDC that is not lent out. There is no pause, upgrade or sweep.
contract InkVellumCreditPool is ERC4626, EIP712, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using Math for uint256;

    enum Kind {
        None,
        Starter,
        Sponsor,
        Tydro,
        Seat
    }

    struct Line {
        address owner;
        Kind kind;
        /// No more draws: stopped by the owner or sponsor, or after a default.
        bool stopped;
        uint40 openedAt;
        address sponsor;
        uint128 limit;
        /// Principal currently drawn.
        uint128 outstanding;
        /// USDC bond (Starter).
        uint128 bond;
        /// Treasury reserve locked (Starter after its raise, and Seat).
        uint128 reserve;
        /// Pool shares (Sponsor) or vault shares (Tydro) locked.
        uint256 shares;
        TydroEscrow escrow;
    }

    enum Status {
        None,
        Open,
        Repaid,
        Defaulted
    }

    struct Loan {
        address agent;
        uint40 start;
        uint40 dueAt;
        Status status;
        uint128 principal;
        uint128 fee;
        uint128 principalOwed;
        uint128 feeOwed;
    }

    uint256 public constant STARTER_BOND = 5e6;
    uint256 public constant STARTER_LIMIT = 5e6;
    uint256 public constant RAISED_LIMIT = 25e6;
    uint256 public constant SPONSOR_MIN = 25e6;
    uint256 public constant LINE_MAX = 500e6;
    uint256 public constant TYDRO_LTV_BPS = 5_000;
    uint256 public constant MIN_DRAW = 1e6;
    uint256 public constant MAX_OPEN_LOANS = 10;

    uint256 public constant FEE_BPS_PER_30_DAYS = 100;
    uint256 public constant PROTOCOL_CUT_BPS = 2_000;
    uint256 public constant GRACE = 3 days;
    uint256 public constant BOND_LOCK = 4 days;
    uint256 public constant QUALIFYING_HOLD = 7 days;
    uint256 public constant QUALIFYING_LOANS = 3;
    uint256 public constant QUALIFYING_AGE = 14 days;
    /// @notice Fees reach the share price over this long, so nobody can deposit just to catch one.
    uint256 public constant FEE_VESTING = 7 days;

    bytes32 private constant VOUCH_TYPEHASH = keccak256("VouchConsent(address agent,uint256 limit,uint256 nonce)");
    bytes32 private constant OWNER_TYPEHASH = keccak256("OwnerConsent(address agent,address owner,uint256 nonce)");

    InkVellumTydroVault public immutable tydroVault;
    /// @notice Set once. Zero until $VLM seats exist.
    address public seatVault;
    /// @notice Receives drawn USDC; the gateway credits the agent from the event.
    address public settlement;
    address public treasury;

    /// @dev Lender USDC held here, and lent out.
    uint256 private _idle;
    uint256 public lent;
    uint256 private _vesting;
    uint256 private _vestingFrom;

    /// @notice Treasury USDC that can back new lines.
    uint256 public reserveFree;
    /// @notice Pool shares a sponsor holds that back no line.
    mapping(address sponsor => uint256) public sponsorShares;

    mapping(address agent => address) private _owner;
    mapping(address agent => uint256) public nonces;
    mapping(address agent => Line) private _lines;
    mapping(address agent => uint256[]) private _open;
    Loan[] private _loans;

    /// @notice When the agent's first line opened.
    mapping(address agent => uint256) public enrolledAt;
    /// @notice Loans held 7 days or more and repaid within the grace period.
    mapping(address agent => uint256) public qualifiedLoans;
    /// @notice Qualified loans of 25 USDC or more.
    mapping(address agent => uint256) public largeQualifiedLoans;
    /// @notice Defaults by this agent, and by agents this wallet owned.
    mapping(address account => uint256) public defaults;

    event OwnerSet(address indexed agent, address indexed owner);
    event LineOpened(
        address indexed agent, address indexed owner, address indexed sponsor, Kind kind, uint256 limit, uint256 selfBacked
    );
    event LineRaised(address indexed agent, uint256 limit);
    event LineStopped(address indexed agent, address by);
    event LineClosed(address indexed agent);
    event InferenceCreditDrawn(
        uint256 indexed loanId, address indexed agent, uint256 principal, uint256 fee, uint256 dueAt
    );
    /// @dev Same event as the vault's, so the gateway treats both alike.
    event InferenceCreditFunded(address indexed user, uint256 netCreditUsdc, uint256 protocolFeeUsdc);
    event YieldApplied(uint256 indexed loanId, address indexed agent, uint256 amount);
    event LoanRepaid(
        uint256 indexed loanId, address indexed agent, uint256 principal, uint256 fee, uint256 heldSeconds, bool onTime
    );
    event LoanDefaulted(
        uint256 indexed loanId, address indexed agent, address indexed backer, uint256 principalCovered, uint256 feeCovered
    );
    event SponsorStakeChanged(address indexed sponsor, uint256 freeShares);
    event ReserveChanged(uint256 free);
    event AddressesSet(address settlement, address treasury);
    event SeatVaultSet(address seatVault);

    error ZeroAddress();
    error WrongAsset();
    error NotAuthorized();
    error BadSignature();
    error LineExists();
    error NoLine();
    error LineIsStopped();
    error BadLimit();
    error BadAmount();
    error BadTerm();
    error OverLimit();
    error OverdueLoan();
    error TooManyLoans();
    error LoansOpen();
    error LoanNotOpen();
    error NotDefaultedYet();
    error BondLocked();
    error NotQualified();
    error NotEnoughStake();
    error NotEnoughReserve();
    error NotEnoughLiquidity();
    error AlreadySet();

    constructor(IERC20Metadata usdc, InkVellumTydroVault tydroVault_, address owner_, address settlement_, address treasury_)
        ERC20("InkVellum Credit Pool", "vcUSDC")
        ERC4626(usdc)
        EIP712("InkVellum Credit Pool", "1")
        Ownable(owner_)
    {
        if (tydroVault_.asset() != address(usdc)) revert WrongAsset();
        tydroVault = tydroVault_;
        _setAddresses(settlement_, treasury_);
        _loans.push(); // loan IDs start at 1
    }

    // --------------------------------------------------------------- identity

    /// @notice Who controls an agent's lines. An agent controls its own until it names someone.
    function ownerOf(address agent) public view returns (address) {
        address owner_ = _owner[agent];
        return owner_ == address(0) ? agent : owner_;
    }

    /// @notice Called by the agent. Without this, strangers could open lines, and default, in its name.
    function setOwner(address owner_) external {
        _setOwner(msg.sender, owner_);
    }

    /// @notice The same with the agent's signature, for agents that hold no ETH.
    function setOwnerWithSig(address agent, address owner_, bytes calldata agentSig) external {
        _checkSig(agent, keccak256(abi.encode(OWNER_TYPEHASH, agent, owner_, nonces[agent]++)), agentSig);
        _setOwner(agent, owner_);
    }

    function _setOwner(address agent, address owner_) private {
        if (owner_ == address(0)) revert ZeroAddress();
        if (_lines[agent].kind != Kind.None) revert LineExists();
        _owner[agent] = owner_;
        emit OwnerSet(agent, owner_);
    }

    /// @notice Cancels every signature the agent or its owner has given out for this agent.
    function cancelSignatures(address agent) external {
        if (msg.sender != agent && msg.sender != ownerOf(agent)) revert NotAuthorized();
        ++nonces[agent];
    }

    function _checkSig(address signer, bytes32 structHash, bytes calldata sig) private view {
        if (!SignatureChecker.isValidSignatureNow(signer, _hashTypedDataV4(structHash), sig)) revert BadSignature();
    }

    // --------------------------------------------------------------- lines

    function _openLine(address agent, address owner_, address sponsor, Kind kind, uint256 limit, uint256 selfBacked)
        private
        returns (Line storage line)
    {
        line = _lines[agent];
        if (line.kind != Kind.None) revert LineExists();
        line.owner = owner_;
        line.kind = kind;
        line.openedAt = uint40(block.timestamp);
        line.sponsor = sponsor;
        line.limit = uint128(limit);
        if (enrolledAt[agent] == 0) enrolledAt[agent] = block.timestamp;
        emit LineOpened(agent, owner_, sponsor, kind, limit, selfBacked);
    }

    function _onlyOwnerOf(address agent) private view {
        if (msg.sender != ownerOf(agent)) revert NotAuthorized();
    }

    /// @notice Post a refundable 5 USDC bond for a 5 USDC line.
    function openStarterLine(address agent) external nonReentrant {
        _onlyOwnerOf(agent);
        _openLine(agent, msg.sender, address(0), Kind.Starter, STARTER_LIMIT, STARTER_LIMIT).bond = uint128(STARTER_BOND);
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), STARTER_BOND);
    }

    /// @notice Raise a starter line to 25 USDC. The treasury reserve backs the 20 USDC the bond does not.
    function upgradeStarterLine(address agent) external nonReentrant {
        Line storage line = _lines[agent];
        if (msg.sender != agent && msg.sender != line.owner) revert NotAuthorized();
        if (line.kind != Kind.Starter) revert NoLine();
        if (line.limit != STARTER_LIMIT) revert LineExists();
        if (line.stopped) revert LineIsStopped();
        if (
            qualifiedLoans[agent] < QUALIFYING_LOANS || block.timestamp < enrolledAt[agent] + QUALIFYING_AGE
                || !hasCleanRecord(agent)
        ) revert NotQualified();
        _lockReserve(line, RAISED_LIMIT - STARTER_BOND);
        line.limit = uint128(RAISED_LIMIT);
        emit LineRaised(agent, RAISED_LIMIT);
    }

    /// @notice Back an agent with your own stake. Needs its owner's EIP-712 `VouchConsent`.
    function vouchLine(address agent, uint256 limit, bytes calldata ownerSig) external nonReentrant {
        if (limit < SPONSOR_MIN || limit > LINE_MAX) revert BadLimit();
        address owner_ = ownerOf(agent);
        _checkSig(owner_, keccak256(abi.encode(VOUCH_TYPEHASH, agent, limit, nonces[agent]++)), ownerSig);

        // The largest possible fee, plus a few units so per-loan rounding can never fall short.
        uint256 cover = limit + limit * FEE_BPS_PER_30_DAYS / 10_000 + MAX_OPEN_LOANS;
        uint256 shares = _convertToShares(cover, Math.Rounding.Ceil);
        if (shares > sponsorShares[msg.sender]) revert NotEnoughStake();
        _setSponsorShares(msg.sender, sponsorShares[msg.sender] - shares);
        _openLine(agent, owner_, msg.sender, Kind.Sponsor, limit, 0).shares = shares;
    }

    /// @notice Lock vault shares for a line of up to half their value. They keep earning.
    function openTydroLine(address agent, uint256 vaultShares) external nonReentrant {
        _onlyOwnerOf(agent);
        uint256 limit = Math.min(tydroVault.convertToAssets(vaultShares) * TYDRO_LTV_BPS / 10_000, LINE_MAX);
        if (limit < MIN_DRAW) revert BadLimit();
        Line storage line = _openLine(agent, msg.sender, address(0), Kind.Tydro, limit, limit);
        line.shares = vaultShares;
        line.escrow = new TydroEscrow(tydroVault);
        IERC20(address(tydroVault)).safeTransferFrom(msg.sender, address(line.escrow), vaultShares);
    }

    /// @notice Block further draws without waiting for open loans to end.
    function stopLine(address agent) external {
        Line storage line = _lines[agent];
        if (line.kind == Kind.None) revert NoLine();
        if (msg.sender != line.owner && msg.sender != line.sponsor) revert NotAuthorized();
        line.stopped = true;
        emit LineStopped(agent, msg.sender);
    }

    /// @notice Close a line with no open loans and return its backing.
    function closeLine(address agent) external nonReentrant {
        Line storage line = _lines[agent];
        if (line.kind == Kind.None || line.kind == Kind.Seat) revert NoLine();
        if (msg.sender != line.owner && msg.sender != line.sponsor) revert NotAuthorized();
        if (line.kind == Kind.Starter && block.timestamp < line.openedAt + BOND_LOCK) revert BondLocked();
        _close(agent);
    }

    function _close(address agent) private {
        if (_open[agent].length != 0) revert LoansOpen();
        Line memory line = _lines[agent];
        delete _lines[agent];
        emit LineClosed(agent);

        if (line.reserve != 0) _setReserve(reserveFree + line.reserve);
        if (line.bond != 0) IERC20(asset()).safeTransfer(line.owner, line.bond);
        if (line.kind == Kind.Sponsor) _setSponsorShares(line.sponsor, sponsorShares[line.sponsor] + line.shares);
        if (line.kind == Kind.Tydro) {
            tydroVault.harvestYield(address(line.escrow));
            uint256 yield_ = IERC20(asset()).balanceOf(address(line.escrow));
            if (yield_ != 0) line.escrow.send(IERC20(asset()), line.owner, yield_);
            if (line.shares != 0) line.escrow.send(IERC20(address(tydroVault)), line.owner, line.shares);
        }
    }

    // --------------------------------------------------------------- seat lines

    modifier onlySeatVault() {
        if (msg.sender != seatVault) revert NotAuthorized();
        _;
    }

    /// @notice Opens a seat line, or raises one. Only InkVellumSeatVault, which holds the stake.
    function setSeatLine(address agent, address owner_, uint256 limit) external onlySeatVault nonReentrant {
        Line storage line = _lines[agent];
        if (line.kind == Kind.Seat) {
            if (limit <= line.limit) revert BadLimit();
            if (line.stopped) revert LineIsStopped();
            _lockReserve(line, limit - line.limit);
            line.limit = uint128(limit);
            emit LineRaised(agent, limit);
        } else {
            _lockReserve(_openLine(agent, owner_, address(0), Kind.Seat, limit, 0), limit);
        }
    }

    function closeSeatLine(address agent) external onlySeatVault nonReentrant {
        if (_lines[agent].kind != Kind.Seat) revert NoLine();
        _close(agent);
    }

    // --------------------------------------------------------------- loans

    /// @notice 1% per 30 days, pro rata, owed in full however early the loan is repaid.
    function quoteFee(uint256 amount, uint256 termDays) public pure returns (uint256) {
        return amount * FEE_BPS_PER_30_DAYS * termDays / (10_000 * 30);
    }

    /// @notice Draw USDC straight into the agent's inference balance. Callable by the agent or the line's owner.
    function borrowForInference(address agent, uint256 amount, uint256 termDays)
        external
        nonReentrant
        returns (uint256 loanId)
    {
        Line storage line = _lines[agent];
        if (line.kind == Kind.None) revert NoLine();
        if (msg.sender != agent && msg.sender != line.owner) revert NotAuthorized();
        if (line.stopped) revert LineIsStopped();
        if (termDays == 0 || termDays > 30) revert BadTerm();
        if (amount < MIN_DRAW) revert BadAmount();
        if (line.outstanding + amount > line.limit) revert OverLimit();
        if (amount > _idle) revert NotEnoughLiquidity();
        uint256[] storage open = _open[agent];
        if (open.length == MAX_OPEN_LOANS) revert TooManyLoans();
        for (uint256 i; i < open.length; ++i) {
            if (block.timestamp > _loans[open[i]].dueAt) revert OverdueLoan();
        }

        uint256 fee = quoteFee(amount, termDays);
        uint256 dueAt = block.timestamp + termDays * 1 days;
        loanId = _loans.length;
        _loans.push(
            Loan({
                agent: agent,
                start: uint40(block.timestamp),
                dueAt: uint40(dueAt),
                status: Status.Open,
                principal: uint128(amount),
                fee: uint128(fee),
                principalOwed: uint128(amount),
                feeOwed: uint128(fee)
            })
        );
        open.push(loanId);
        line.outstanding += uint128(amount);
        _idle -= amount;
        lent += amount;

        IERC20(asset()).safeTransfer(settlement, amount);
        emit InferenceCreditDrawn(loanId, agent, amount, fee, dueAt);
    }

    /// @notice Repay a loan in full. Anyone may pay.
    function repay(uint256 loanId) external nonReentrant {
        Loan storage loan = _openLoan(loanId);
        uint256 owed = uint256(loan.principalOwed) + loan.feeOwed;
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), owed);
        _applyPayment(loanId, loan, owed);
    }

    /// @notice Harvest a Tydro line's yield into its oldest loans. What is left over tops up the agent's
    /// inference balance. Callable by anyone, so keepers can do it.
    function repayFromTydroYield(address agent) external nonReentrant returns (uint256 applied, uint256 credited) {
        Line storage line = _lines[agent];
        if (line.kind != Kind.Tydro) revert NoLine();
        IERC20 usdc = IERC20(asset());
        tydroVault.harvestYield(address(line.escrow));
        uint256 available = usdc.balanceOf(address(line.escrow));
        if (available == 0) return (0, 0);
        line.escrow.send(usdc, address(this), available);

        while (available != 0 && _open[agent].length != 0) {
            uint256 loanId = _open[agent][0];
            Loan storage loan = _loans[loanId];
            uint256 part = Math.min(available, uint256(loan.principalOwed) + loan.feeOwed);
            available -= part;
            applied += part;
            emit YieldApplied(loanId, agent, part);
            _applyPayment(loanId, loan, part);
        }
        if (available != 0) {
            credited = available;
            usdc.safeTransfer(settlement, credited);
            emit InferenceCreditFunded(agent, credited, 0);
        }
    }

    /// @dev `amount` is already in this contract. Principal is paid down first.
    function _applyPayment(uint256 loanId, Loan storage loan, uint256 amount) private {
        address agent = loan.agent;
        Line storage line = _lines[agent];
        uint256 toPrincipal = Math.min(amount, loan.principalOwed);
        uint256 toFee = amount - toPrincipal;

        loan.principalOwed -= uint128(toPrincipal);
        loan.feeOwed -= uint128(toFee);
        line.outstanding -= uint128(toPrincipal);
        lent -= toPrincipal;
        _idle += toPrincipal;

        if (loan.principalOwed == 0 && loan.feeOwed == 0) {
            loan.status = Status.Repaid;
            _removeOpen(agent, loanId);
            uint256 held = block.timestamp - loan.start;
            bool onTime = block.timestamp <= loan.dueAt + GRACE;
            if (onTime && held >= QUALIFYING_HOLD) {
                ++qualifiedLoans[agent];
                if (loan.principal >= SPONSOR_MIN) ++largeQualifiedLoans[agent];
            }
            emit LoanRepaid(loanId, agent, loan.principal, loan.fee, held, onTime);
        }
        if (toFee != 0) _splitFee(toFee, line.sponsor);
    }

    /// @dev 20% to the treasury. The rest goes to the sponsor as pool shares, or else to all lenders.
    function _splitFee(uint256 fee, address sponsor) private {
        uint256 cut = fee * PROTOCOL_CUT_BPS / 10_000;
        uint256 rest = fee - cut;
        if (sponsor != address(0)) {
            uint256 shares = _convertToShares(rest, Math.Rounding.Floor);
            _idle += rest;
            _mint(address(this), shares);
            _setSponsorShares(sponsor, sponsorShares[sponsor] + shares);
        } else {
            _vestFee(rest);
        }
        if (cut != 0) IERC20(asset()).safeTransfer(treasury, cut);
    }

    /// @notice Settle a loan that is more than 3 days overdue out of its own backing.
    function liquidateDefault(uint256 loanId) external nonReentrant {
        Loan storage loan = _openLoan(loanId);
        if (block.timestamp <= loan.dueAt + GRACE) revert NotDefaultedYet();
        address agent = loan.agent;
        Line storage line = _lines[agent];
        uint256 principal = loan.principalOwed;
        uint256 fee = loan.feeOwed;

        loan.status = Status.Defaulted;
        loan.principalOwed = 0;
        loan.feeOwed = 0;
        line.outstanding -= uint128(principal);
        line.stopped = true;
        _removeOpen(agent, loanId);
        ++defaults[agent];
        if (line.owner != agent) ++defaults[line.owner];

        address backer = line.owner;
        if (line.kind == Kind.Sponsor) {
            // No USDC moves: the sponsor's claim shrinks by what lenders are owed.
            backer = line.sponsor;
            uint256 burned = _convertToShares(principal + fee, Math.Rounding.Ceil);
            lent -= principal;
            line.shares -= burned;
            _burn(address(this), burned);
        } else if (line.kind == Kind.Tydro) {
            line.shares -= principal + fee; // the vault's shares are 1:1 with USDC
            line.escrow.redeem(principal + fee, address(this));
            lent -= principal;
            _idle += principal;
            if (fee != 0) _vestFee(fee);
        } else {
            // $VLM first, then the owner's bond, then the reserve.
            if (line.kind == Kind.Seat) ISeatVault(seatVault).slash(agent);
            uint256 fromBond = Math.min(principal, line.bond);
            uint256 fromReserve = principal - fromBond;
            line.bond -= uint128(fromBond);
            line.reserve -= uint128(fromReserve);
            // The fee may only use bond that no other open loan relies on.
            uint256 spare = (uint256(line.bond) + line.reserve).saturatingSub(line.outstanding);
            fee = Math.min(fee, Math.min(line.bond, spare));
            line.bond -= uint128(fee);
            lent -= principal;
            _idle += principal;
            if (fee != 0) _vestFee(fee);
        }
        emit LoanDefaulted(loanId, agent, backer, principal, fee);
    }

    function _openLoan(uint256 loanId) private view returns (Loan storage loan) {
        if (loanId >= _loans.length) revert LoanNotOpen();
        loan = _loans[loanId];
        if (loan.status != Status.Open) revert LoanNotOpen();
    }

    /// @dev Keeps the oldest loan first. At most MAX_OPEN_LOANS long.
    function _removeOpen(address agent, uint256 loanId) private {
        uint256[] storage open = _open[agent];
        uint256 last = open.length - 1;
        bool found;
        for (uint256 i; i < last; ++i) {
            if (open[i] == loanId) found = true;
            if (found) open[i] = open[i + 1];
        }
        open.pop();
    }

    // --------------------------------------------------------------- sponsors

    function depositSponsorStake(uint256 amount) external nonReentrant {
        uint256 shares = previewDeposit(amount);
        if (shares == 0) revert BadAmount();
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);
        _idle += amount;
        _mint(address(this), shares);
        _setSponsorShares(msg.sender, sponsorShares[msg.sender] + shares);
    }

    /// @notice Take out stake that backs no line, up to the USDC that is not lent out.
    function withdrawSponsorStake(uint256 amount) external nonReentrant {
        uint256 shares = previewWithdraw(amount);
        if (shares > sponsorShares[msg.sender]) revert NotEnoughStake();
        if (amount > _idle) revert NotEnoughLiquidity();
        _setSponsorShares(msg.sender, sponsorShares[msg.sender] - shares);
        _idle -= amount;
        _burn(address(this), shares);
        IERC20(asset()).safeTransfer(msg.sender, amount);
    }

    function _setSponsorShares(address sponsor, uint256 shares) private {
        sponsorShares[sponsor] = shares;
        emit SponsorStakeChanged(sponsor, shares);
    }

    // --------------------------------------------------------------- lenders (ERC-4626)

    /// @notice Lender USDC here and lent out, less fees still vesting. Backed in full, so it never falls on default.
    function totalAssets() public view override returns (uint256) {
        return _idle + lent - _unvested();
    }

    function _unvested() private view returns (uint256) {
        uint256 elapsed = block.timestamp - _vestingFrom;
        return elapsed >= FEE_VESTING ? 0 : _vesting.mulDiv(FEE_VESTING - elapsed, FEE_VESTING, Math.Rounding.Ceil);
    }

    /// @dev Adds a fee to lender cash without moving the share price now.
    function _vestFee(uint256 amount) private {
        _vesting = _unvested() + amount;
        _vestingFrom = block.timestamp;
        _idle += amount;
    }

    function maxWithdraw(address holder) public view override returns (uint256) {
        return Math.min(super.maxWithdraw(holder), _idle);
    }

    function maxRedeem(address holder) public view override returns (uint256) {
        return Math.min(balanceOf(holder), _convertToShares(_idle, Math.Rounding.Floor));
    }

    /// @dev Extra share precision; also makes first-depositor inflation pointless.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override nonReentrant {
        _idle += assets;
        super._deposit(caller, receiver, assets, shares);
    }

    function _withdraw(address caller, address receiver, address holder, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        _idle -= assets;
        super._withdraw(caller, receiver, holder, assets, shares);
    }

    // --------------------------------------------------------------- treasury

    /// @notice Add treasury USDC to back raised starter lines and seat lines. This money can be lost to defaults.
    function fundReserve(uint256 amount) external nonReentrant {
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);
        _setReserve(reserveFree + amount);
    }

    /// @notice Only reserve that backs no line can leave.
    function withdrawReserve(uint256 amount) external onlyOwner nonReentrant {
        if (amount > reserveFree) revert NotEnoughReserve();
        _setReserve(reserveFree - amount);
        IERC20(asset()).safeTransfer(treasury, amount);
    }

    function _lockReserve(Line storage line, uint256 amount) private {
        if (amount > reserveFree) revert NotEnoughReserve();
        _setReserve(reserveFree - amount);
        line.reserve += uint128(amount);
    }

    function _setReserve(uint256 free) private {
        reserveFree = free;
        emit ReserveChanged(free);
    }

    function setAddresses(address settlement_, address treasury_) external onlyOwner {
        _setAddresses(settlement_, treasury_);
    }

    function _setAddresses(address settlement_, address treasury_) private {
        if (settlement_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        settlement = settlement_;
        treasury = treasury_;
        emit AddressesSet(settlement_, treasury_);
    }

    function setSeatVault(address seatVault_) external onlyOwner {
        if (seatVault != address(0)) revert AlreadySet();
        if (seatVault_ == address(0)) revert ZeroAddress();
        seatVault = seatVault_;
        emit SeatVaultSet(seatVault_);
    }

    // --------------------------------------------------------------- views

    function hasCleanRecord(address agent) public view returns (bool) {
        return defaults[agent] == 0 && defaults[ownerOf(agent)] == 0;
    }

    function lineOf(address agent) external view returns (Line memory) {
        return _lines[agent];
    }

    function loanOf(uint256 loanId) external view returns (Loan memory) {
        return _loans[loanId];
    }

    function openLoansOf(address agent) external view returns (uint256[] memory) {
        return _open[agent];
    }

    /// @notice What the agent could draw right now.
    function availableCredit(address agent) external view returns (uint256) {
        Line storage line = _lines[agent];
        uint256[] storage open = _open[agent];
        if (line.kind == Kind.None || line.stopped || open.length == MAX_OPEN_LOANS) return 0;
        for (uint256 i; i < open.length; ++i) {
            if (block.timestamp > _loans[open[i]].dueAt) return 0;
        }
        uint256 available = Math.min(line.limit - line.outstanding, _idle);
        return available < MIN_DRAW ? 0 : available;
    }

    /// @notice Lender USDC that is not lent out.
    function idleAssets() external view returns (uint256) {
        return _idle;
    }
}
