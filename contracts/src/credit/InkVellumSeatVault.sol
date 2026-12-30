// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {InkVellumCreditPool} from "./InkVellumCreditPool.sol";

/// @title inkVellum Seat Vault
/// @notice An agent's owner stakes $VLM for a larger, treasury-backed line. UNAUDITED.
///
/// One seat backs one agent and stays locked while its line is open. On default the whole seat is
/// slashed to the treasury before the pool's reserve pays, so the same stake is never relied on twice.
/// There is no price oracle: the reserve backs each line in USDC, and the stake is a deterrent whose
/// market value the stake sizes must track.
contract InkVellumSeatVault is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Seat {
        address owner;
        uint40 since;
        uint8 tier;
        uint256 amount;
        /// The agent's large qualified loans when the seat opened. Only later ones count.
        uint256 loansBefore;
    }

    uint256 public constant T1_LIMIT = 50e6;
    uint256 public constant T2_LIMIT = 100e6;
    uint256 public constant T2_AGE = 14 days;
    uint256 public constant T2_LOANS = 3;

    IERC20 public immutable vlm;
    InkVellumCreditPool public immutable creditPool;
    address public treasury;
    /// @notice $VLM needed for each tier. Changes apply to new stakes and upgrades only.
    uint256 public t1Stake;
    uint256 public t2Stake;
    mapping(address agent => Seat) public seats;

    event SeatStaked(address indexed agent, address indexed owner, uint8 tier, uint256 amount);
    event SeatReleased(address indexed agent, address indexed owner, uint256 amount);
    event SeatSlashed(address indexed agent, address indexed owner, uint256 amount);
    event StakesSet(uint256 t1Stake, uint256 t2Stake);
    event TreasurySet(address treasury);

    error NotAuthorized();
    error NotQualified();
    error SeatExists();
    error BadStake();
    error ZeroAddress();

    constructor(IERC20 vlm_, InkVellumCreditPool creditPool_, address owner_, address treasury_, uint256 t1, uint256 t2)
        Ownable(owner_)
    {
        vlm = vlm_;
        creditPool = creditPool_;
        _setTreasury(treasury_);
        _setStakes(t1, t2);
    }

    /// @notice Tier 1: a 50 USDC line. Needs at least one qualified loan and no defaults.
    function stake(address agent) external nonReentrant {
        if (msg.sender != creditPool.ownerOf(agent)) revert NotAuthorized();
        if (seats[agent].tier != 0) revert SeatExists();
        if (creditPool.qualifiedLoans(agent) == 0 || !creditPool.hasCleanRecord(agent)) revert NotQualified();
        seats[agent] = Seat(msg.sender, uint40(block.timestamp), 1, t1Stake, creditPool.largeQualifiedLoans(agent));
        _pull(t1Stake);
        creditPool.setSeatLine(agent, msg.sender, T1_LIMIT);
        emit SeatStaked(agent, msg.sender, 1, t1Stake);
    }

    /// @notice Tier 2: a 100 USDC line, after 14 days and three qualified loans of 25 USDC or more at tier 1.
    function upgrade(address agent) external nonReentrant {
        Seat storage seat = seats[agent];
        if (msg.sender != seat.owner) revert NotAuthorized();
        if (seat.tier != 1) revert SeatExists();
        if (
            block.timestamp < seat.since + T2_AGE
                || creditPool.largeQualifiedLoans(agent) < seat.loansBefore + T2_LOANS || !creditPool.hasCleanRecord(agent)
        ) revert NotQualified();
        uint256 topUp = t2Stake > seat.amount ? t2Stake - seat.amount : 0;
        seat.tier = 2;
        seat.amount += topUp;
        if (topUp != 0) _pull(topUp);
        creditPool.setSeatLine(agent, msg.sender, T2_LIMIT);
        emit SeatStaked(agent, msg.sender, 2, seat.amount);
    }

    /// @notice Close the line and take the stake back. Reverts while any loan is open.
    function unstake(address agent) external nonReentrant {
        Seat memory seat = seats[agent];
        if (msg.sender != seat.owner) revert NotAuthorized();
        delete seats[agent];
        creditPool.closeSeatLine(agent);
        if (seat.amount != 0) vlm.safeTransfer(seat.owner, seat.amount);
        emit SeatReleased(agent, seat.owner, seat.amount);
    }

    /// @notice Called by the pool at the start of a default. Later defaults on the same line find it empty.
    function slash(address agent) external nonReentrant {
        if (msg.sender != address(creditPool)) revert NotAuthorized();
        Seat storage seat = seats[agent];
        uint256 amount = seat.amount;
        if (amount == 0) return;
        seat.amount = 0;
        vlm.safeTransfer(treasury, amount);
        emit SeatSlashed(agent, seat.owner, amount);
    }

    /// @dev Refuses tokens that arrive short, since the seat records the full amount.
    function _pull(uint256 amount) private {
        uint256 before = vlm.balanceOf(address(this));
        vlm.safeTransferFrom(msg.sender, address(this), amount);
        if (vlm.balanceOf(address(this)) - before != amount) revert BadStake();
    }

    function setStakes(uint256 t1, uint256 t2) external onlyOwner {
        _setStakes(t1, t2);
    }

    function setTreasury(address treasury_) external onlyOwner {
        _setTreasury(treasury_);
    }

    function _setStakes(uint256 t1, uint256 t2) private {
        if (t1 == 0 || t2 < t1) revert BadStake();
        t1Stake = t1;
        t2Stake = t2;
        emit StakesSet(t1, t2);
    }

    function _setTreasury(address treasury_) private {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }
}
