// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20, IERC20Metadata, ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IAavePool} from "./IAavePool.sol";

/// @title inkVellum Tydro Vault
/// @notice Deposits earn Tydro interest, and that interest buys AI inference credits. UNAUDITED.
///
/// One share is always one unit of deposited principal, so `totalSupply()` is the total principal.
/// Interest never changes the share price. It is tracked per holder and leaves only via `harvestYield`.
///
/// There is no pause, upgrade, sweep or admin path to deposits: the owner can change only the fee
/// (up to 20%) and the two payout addresses.
///
/// Withdrawals depend on Tydro: if its pool is fully borrowed or suffers a loss, they wait on it.
contract InkVellumTydroVault is ERC4626, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using Math for uint256;

    uint256 public constant MAX_FEE_BPS = 2_000;
    /// @notice Kept above principal to absorb Aave's one-unit roundings. Never harvested.
    uint256 public constant ROUNDING_BUFFER = 1_000;
    uint256 private constant RAY = 1e27;

    IAavePool public immutable pool;
    IERC20 public immutable aToken;

    uint256 public feeBps = 1_000;
    /// @notice Receives net yield, which the gateway mirrors as the user's credit.
    address public creditTreasury;
    address public feeRecipient;

    /// @dev Cumulative yield per share, in ray.
    uint256 private _yieldIndex;
    /// @dev Yield assigned to holders but not yet harvested.
    uint256 private _assignedYield;
    mapping(address user => uint256) private _userIndex;
    mapping(address user => uint256) private _accrued;
    /// @notice Where a holder's net yield goes instead of the credit treasury. Zero means the treasury.
    mapping(address user => address) public yieldReceiver;

    event InferenceCreditFunded(address indexed user, uint256 netCreditUsdc, uint256 protocolFeeUsdc);
    event YieldRedirected(address indexed user, address indexed receiver, uint256 net, uint256 protocolFeeUsdc);
    event YieldReceiverSet(address indexed user, address receiver);
    event FeeUpdated(uint256 feeBps);
    event RecipientsUpdated(address creditTreasury, address feeRecipient);

    error FeeTooHigh();
    error ZeroAddress();
    error AssetNotListed();
    error PrincipalAtRisk();

    constructor(IERC20Metadata asset_, IAavePool pool_, address owner_, address creditTreasury_, address feeRecipient_)
        ERC20(string.concat("InkVellum Tydro ", asset_.symbol()), string.concat("vt", asset_.symbol()))
        ERC4626(asset_)
        Ownable(owner_)
    {
        address aToken_ = pool_.getReserveData(address(asset_)).aTokenAddress;
        if (aToken_ == address(0)) revert AssetNotListed();
        pool = pool_;
        aToken = IERC20(aToken_);
        _setRecipients(creditTreasury_, feeRecipient_);
        IERC20(address(asset_)).forceApprove(address(pool_), type(uint256).max);
    }

    // ---------------------------------------------------------------- yield

    /// @notice Turns a user's interest into inference credit. Callable by anyone, so keepers can do it.
    /// @return netCredit Amount sent to the credit treasury, or to the holder's `yieldReceiver`.
    /// @return protocolFee Amount sent to the fee recipient.
    function harvestYield(address user) external nonReentrant returns (uint256 netCredit, uint256 protocolFee) {
        _accrue();
        _settle(user);

        uint256 amount = Math.min(_accrued[user], _surplus());
        if (amount == 0) return (0, 0);

        _accrued[user] -= amount;
        _assignedYield -= amount;
        protocolFee = amount.mulDiv(feeBps, 10_000);
        netCredit = amount - protocolFee;

        address receiver = yieldReceiver[user];
        bool redirected = receiver != address(0);
        if (netCredit != 0) pool.withdraw(asset(), netCredit, redirected ? receiver : creditTreasury);
        if (protocolFee != 0) pool.withdraw(asset(), protocolFee, feeRecipient);
        if (aToken.balanceOf(address(this)) < totalSupply()) revert PrincipalAtRisk();

        // Only yield that reached the credit treasury may be announced as inference credit.
        if (redirected) emit YieldRedirected(user, receiver, netCredit, protocolFee);
        else emit InferenceCreditFunded(user, netCredit, protocolFee);
    }

    /// @notice Sends the caller's future yield to `receiver`, for example to repay a loan. Zero undoes it.
    function setYieldReceiver(address receiver) external {
        yieldReceiver[msg.sender] = receiver;
        emit YieldReceiverSet(msg.sender, receiver);
    }

    /// @notice Interest a user could harvest now, before the protocol fee.
    function pendingYield(address user) external view returns (uint256) {
        (uint256 indexGain,) = _newYield();
        uint256 earned = balanceOf(user).mulDiv(_yieldIndex + indexGain - _userIndex[user], RAY);
        return Math.min(_accrued[user] + earned, _surplus());
    }

    /// @notice Adds to the rounding buffer. A gift to the vault: it mints no shares.
    function seedBuffer(uint256 amount) external nonReentrant {
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);
        pool.supply(asset(), amount, address(this), 0);
    }

    /// @dev Everything above principal and the buffer. Zero, never negative, after a loss.
    function _surplus() private view returns (uint256) {
        return aToken.balanceOf(address(this)).saturatingSub(totalSupply() + ROUNDING_BUFFER);
    }

    function _newYield() private view returns (uint256 indexGain, uint256 assigned) {
        uint256 supply = totalSupply();
        if (supply == 0) return (0, 0);
        indexGain = _surplus().saturatingSub(_assignedYield).mulDiv(RAY, supply);
        // Rounded up so the total always covers what holders accrue; still never above the surplus.
        assigned = indexGain.mulDiv(supply, RAY, Math.Rounding.Ceil);
    }

    function _accrue() private {
        (uint256 indexGain, uint256 assigned) = _newYield();
        _yieldIndex += indexGain;
        _assignedYield += assigned;
    }

    function _settle(address user) private {
        uint256 index = _yieldIndex;
        _accrued[user] += balanceOf(user).mulDiv(index - _userIndex[user], RAY);
        _userIndex[user] = index;
    }

    /// @dev Banks yield at the old balances before any balance changes. Mints and burns accrue
    ///      in `_deposit` and `_withdraw`, before the pool balance moves.
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) _accrue();
        if (from != address(0)) _settle(from);
        if (to != address(0)) _settle(to);
        super._update(from, to, value);
    }

    // ------------------------------------------------------------- ERC-4626

    /// @notice Principal only. Interest is reported by `pendingYield`.
    function totalAssets() public view override returns (uint256) {
        return totalSupply();
    }

    /// @notice Limited by what Tydro can pay out right now.
    function maxWithdraw(address owner_) public view override returns (uint256) {
        uint256 payable_ = Math.min(aToken.balanceOf(address(this)), IERC20(asset()).balanceOf(address(aToken)));
        return Math.min(balanceOf(owner_), payable_);
    }

    function maxRedeem(address owner_) public view override returns (uint256) {
        return maxWithdraw(owner_);
    }

    function _convertToShares(uint256 assets, Math.Rounding) internal pure override returns (uint256) {
        return assets;
    }

    function _convertToAssets(uint256 shares, Math.Rounding) internal pure override returns (uint256) {
        return shares;
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override nonReentrant {
        _accrue();
        IERC20(asset()).safeTransferFrom(caller, address(this), assets);
        pool.supply(asset(), assets, address(this), 0);
        _mint(receiver, shares);
        emit Deposit(caller, receiver, assets, shares);
    }

    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        _accrue();
        if (caller != owner_) _spendAllowance(owner_, caller, shares);
        _burn(owner_, shares);
        if (assets != 0) pool.withdraw(asset(), assets, receiver);
        emit Withdraw(caller, receiver, owner_, assets, shares);
    }

    // ---------------------------------------------------------------- owner

    function setFee(uint256 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = newFeeBps;
        emit FeeUpdated(newFeeBps);
    }

    function setRecipients(address creditTreasury_, address feeRecipient_) external onlyOwner {
        _setRecipients(creditTreasury_, feeRecipient_);
    }

    function _setRecipients(address creditTreasury_, address feeRecipient_) private {
        if (creditTreasury_ == address(0) || feeRecipient_ == address(0)) revert ZeroAddress();
        creditTreasury = creditTreasury_;
        feeRecipient = feeRecipient_;
        emit RecipientsUpdated(creditTreasury_, feeRecipient_);
    }
}
