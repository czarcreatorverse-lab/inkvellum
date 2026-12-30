// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {InkVellumTydroVault} from "../src/InkVellumTydroVault.sol";
import {TydroEscrow} from "../src/credit/TydroEscrow.sol";
import {InkVellumCreditPool as Pool} from "../src/credit/InkVellumCreditPool.sol";
import {InkVellumSeatVault} from "../src/credit/InkVellumSeatVault.sol";
import {MockPool, MockUSD} from "./MockAave.sol";

contract MockVLM is ERC20("inkVellum", "VLM") {
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev USDC that calls out on every transfer, which real USDC does not. Used to try re-entering.
contract HookUSD is MockUSD {
    address target;
    bytes data;
    bytes public result;

    function arm(address target_, bytes calldata data_) external {
        (target, data) = (target_, data_);
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (target != address(0)) {
            address t = target;
            target = address(0);
            (, result) = t.call(data);
        }
    }
}

abstract contract CreditBase is Test {
    MockUSD usd;
    MockPool aave;
    InkVellumTydroVault vault;
    Pool pool;
    MockVLM vlm;
    InkVellumSeatVault seat;

    address admin = makeAddr("admin");
    address settlement = makeAddr("settlement");
    address treasury = makeAddr("treasury");
    address lp = makeAddr("lp");
    address sponsor = makeAddr("sponsor");
    address owner;
    uint256 ownerKey;
    address agent;
    uint256 agentKey;

    uint256 constant T1 = 1_000e18;
    uint256 constant T2 = 2_500e18;

    function _deploy(MockUSD usd_) internal {
        (owner, ownerKey) = makeAddrAndKey("owner");
        (agent, agentKey) = makeAddrAndKey("agent");
        vm.warp(1_800_000_000);
        usd = usd_;
        aave = new MockPool(usd);
        vault = new InkVellumTydroVault(usd, aave, admin, settlement, treasury);
        pool = new Pool(usd, vault, admin, settlement, treasury);
        vlm = new MockVLM();
        seat = new InkVellumSeatVault(vlm, pool, admin, treasury, T1, T2);
        vm.prank(admin);
        pool.setSeatVault(address(seat));

        usd.mint(address(this), 10_000);
        usd.approve(address(vault), 10_000);
        vault.seedBuffer(10_000);
        _fund(lp, 10_000e6);
        vm.prank(lp);
        pool.deposit(10_000e6, lp);
        vm.prank(agent);
        pool.setOwner(owner);
    }

    function _fund(address who, uint256 amount) internal {
        usd.mint(who, amount);
        vm.startPrank(who);
        usd.approve(address(pool), type(uint256).max);
        usd.approve(address(vault), type(uint256).max);
        vm.stopPrank();
    }

    function _starter() internal {
        _fund(owner, 5e6);
        vm.prank(owner);
        pool.openStarterLine(agent);
    }

    function _borrow(uint256 amount, uint256 term) internal returns (uint256 id) {
        vm.prank(agent);
        id = pool.borrowForInference(agent, amount, term);
    }

    function _repay(uint256 id) internal {
        _fund(agent, 1_000e6);
        vm.prank(agent);
        pool.repay(id);
    }

    function _qualify(uint256 loans, uint256 amount) internal {
        for (uint256 i; i < loans; ++i) {
            uint256 id = _borrow(amount, 7);
            skip(7 days);
            _repay(id);
        }
    }

    function _consent(uint256 key, address agent_, uint256 limit) internal view returns (bytes memory) {
        bytes32 h = keccak256(
            abi.encode(keccak256("VouchConsent(address agent,uint256 limit,uint256 nonce)"), agent_, limit, pool.nonces(agent_))
        );
        return _sign(key, h);
    }

    function _sign(uint256 key, bytes32 structHash) internal view returns (bytes memory) {
        (, string memory name, string memory version, uint256 chain, address at,,) = pool.eip712Domain();
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                chain,
                at
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked(hex"1901", domain, structHash)));
        return abi.encodePacked(r, s, v);
    }

    function _vouch(uint256 limit) internal {
        _fund(sponsor, 2_000e6);
        bytes memory sig = _consent(ownerKey, agent, limit);
        vm.startPrank(sponsor);
        pool.depositSponsorStake(1_000e6);
        pool.vouchLine(agent, limit, sig);
        vm.stopPrank();
    }

    function _tydro(uint256 amount) internal {
        _fund(owner, amount);
        vm.startPrank(owner);
        vault.deposit(amount, owner);
        vault.approve(address(pool), amount);
        pool.openTydroLine(agent, amount);
        vm.stopPrank();
    }

    function _reserve(uint256 amount) internal {
        _fund(admin, amount);
        vm.prank(admin);
        pool.fundReserve(amount);
    }

    function _toDefault() internal {
        skip(30 days + 3 days + 1);
    }

    /// One whole share-unit's value, scaled up so tiny moves show.
    function _price() internal view returns (uint256) {
        return pool.convertToAssets(1e30);
    }
}

contract CreditPoolTest is CreditBase {
    function setUp() public {
        _deploy(new MockUSD());
    }

    // ------------------------------------------------------------ fees and draws

    function test_FeeIsOnePercentPer30Days() public view {
        assertEq(pool.quoteFee(100e6, 30), 1e6);
        assertEq(pool.quoteFee(100e6, 14), 466_666);
        assertEq(pool.quoteFee(100e6, 7), 233_333);
        assertEq(pool.quoteFee(5e6, 7), 11_666);
    }

    function testFuzz_FeeFormula(uint256 amount, uint256 term) public view {
        amount = bound(amount, 1e6, 500e6);
        term = bound(term, 1, 30);
        assertEq(pool.quoteFee(amount, term), amount * 100 * term / 300_000);
        assertLe(pool.quoteFee(amount, term), amount / 100);
    }

    function test_DrawGoesStraightToSettlement() public {
        _starter();
        vm.expectEmit(address(pool));
        emit Pool.InferenceCreditDrawn(1, agent, 5e6, 11_666, block.timestamp + 7 days);
        _borrow(5e6, 7);
        assertEq(usd.balanceOf(settlement), 5e6);
        assertEq(usd.balanceOf(agent), 0);
        assertEq(pool.availableCredit(agent), 0);
    }

    function test_FeeIsDueInFullOnEarlyRepayment() public {
        _starter();
        uint256 id = _borrow(5e6, 30);
        _fund(agent, 100e6);
        vm.prank(agent);
        pool.repay(id);
        assertEq(usd.balanceOf(agent), 100e6 - 5e6 - 50_000);
        assertEq(usd.balanceOf(treasury), 10_000);
        assertEq(pool.availableCredit(agent), 5e6);
        assertEq(pool.qualifiedLoans(agent), 0);
        vm.expectRevert(Pool.LoanNotOpen.selector);
        pool.repay(id);
    }

    function test_DrawLimits() public {
        vm.expectRevert(Pool.NoLine.selector);
        _borrow(1e6, 7);
        _starter();
        vm.expectRevert(Pool.OverLimit.selector);
        _borrow(5e6 + 1, 7);
        vm.expectRevert(Pool.BadAmount.selector);
        _borrow(1e6 - 1, 7);
        vm.expectRevert(Pool.BadTerm.selector);
        _borrow(1e6, 31);
        vm.expectRevert(Pool.BadTerm.selector);
        _borrow(1e6, 0);
        vm.expectRevert(Pool.NotAuthorized.selector);
        pool.borrowForInference(agent, 1e6, 7);
        vm.expectRevert(Pool.LoanNotOpen.selector);
        pool.repay(0);
        vm.expectRevert(Pool.LoanNotOpen.selector);
        pool.repay(99);
        _borrow(1e6, 7);
        skip(7 days + 1);
        assertEq(pool.availableCredit(agent), 0);
        vm.expectRevert(Pool.OverdueLoan.selector);
        _borrow(1e6, 7);
    }

    // ------------------------------------------------------------ starter

    function test_StarterRaisesTo25AfterThreeQualifiedLoans() public {
        _reserve(20e6);
        _starter();
        _qualify(2, 5e6);
        vm.prank(owner);
        vm.expectRevert(Pool.NotQualified.selector);
        pool.upgradeStarterLine(agent);
        _qualify(1, 5e6);
        vm.prank(owner);
        pool.upgradeStarterLine(agent);
        assertEq(pool.availableCredit(agent), 25e6);
        assertEq(pool.reserveFree(), 0);
        vm.prank(owner);
        vm.expectRevert(Pool.LineExists.selector);
        pool.upgradeStarterLine(agent);
    }

    function test_RaiseNeedsFourteenDaysAndReserve() public {
        _starter();
        uint256[3] memory ids = [_borrow(1e6, 7), _borrow(1e6, 7), _borrow(1e6, 7)];
        skip(7 days);
        for (uint256 i; i < 3; ++i) _repay(ids[i]);
        assertEq(pool.qualifiedLoans(agent), 3);
        vm.startPrank(owner);
        vm.expectRevert(Pool.NotQualified.selector);
        pool.upgradeStarterLine(agent);
        skip(7 days);
        // Nothing may be lent beyond the bond unless someone's money stands behind it.
        vm.expectRevert(Pool.NotEnoughReserve.selector);
        pool.upgradeStarterLine(agent);
    }

    function test_ShortOrLateLoansDoNotQualify() public {
        _starter();
        uint256 id = _borrow(5e6, 14);
        skip(7 days - 1);
        _repay(id);
        assertEq(pool.qualifiedLoans(agent), 0);
        id = _borrow(5e6, 7);
        skip(10 days + 1);
        _repay(id);
        assertEq(pool.qualifiedLoans(agent), 0);
        id = _borrow(5e6, 7);
        skip(10 days);
        _repay(id);
        assertEq(pool.qualifiedLoans(agent), 1);
    }

    function test_BondComesBackAfterFourDaysAndNoDebt() public {
        _starter();
        uint256 id = _borrow(5e6, 7);
        vm.startPrank(owner);
        vm.expectRevert(Pool.BondLocked.selector);
        pool.closeLine(agent);
        skip(4 days);
        vm.expectRevert(Pool.LoansOpen.selector);
        pool.closeLine(agent);
        vm.stopPrank();
        _repay(id);
        vm.expectRevert(Pool.NotAuthorized.selector);
        pool.closeLine(agent);
        vm.prank(owner);
        pool.closeLine(agent);
        assertEq(usd.balanceOf(owner), 5e6);
    }

    function test_StarterDefaultTakesTheBondOnly() public {
        _starter();
        uint256 id = _borrow(5e6, 30);
        uint256 price = _price();
        _toDefault();
        pool.liquidateDefault(id);
        assertEq(_price(), price);
        assertEq(pool.totalAssets(), 10_000e6);
        assertEq(pool.defaults(agent), 1);
        assertEq(pool.defaults(owner), 1);
        vm.expectRevert(Pool.LineIsStopped.selector);
        _borrow(1e6, 7);
        vm.prank(owner);
        pool.closeLine(agent);
        assertEq(usd.balanceOf(owner), 0);
    }

    /// The first default's fee must not eat the bond that a second loan's principal relies on.
    function test_TwoDefaultsOnOneBondStillCoverPrincipal() public {
        _starter();
        uint256 a = _borrow(2.5e6, 30);
        uint256 b = _borrow(2.5e6, 30);
        _toDefault();
        pool.liquidateDefault(a);
        pool.liquidateDefault(b);
        assertEq(pool.totalAssets(), 10_000e6);
    }

    function test_SpareBondCoversTheFee() public {
        _starter();
        uint256 id = _borrow(2e6, 30);
        _toDefault();
        pool.liquidateDefault(id);
        skip(7 days);
        assertEq(pool.totalAssets(), 10_000e6 + 20_000);
        vm.prank(owner);
        pool.closeLine(agent);
        assertEq(usd.balanceOf(owner), 5e6 - 2e6 - 20_000);
    }

    function test_RaisedLineDefaultUsesBondThenReserve() public {
        _reserve(50e6);
        _starter();
        _qualify(3, 5e6);
        vm.prank(agent);
        pool.upgradeStarterLine(agent);
        skip(7 days);
        uint256 assets = pool.totalAssets();
        uint256 id = _borrow(15e6, 30);
        _toDefault();
        pool.liquidateDefault(id);
        assertEq(pool.totalAssets(), assets);
        vm.prank(owner);
        pool.closeLine(agent);
        assertEq(pool.reserveFree(), 40e6);
    }

    function test_StrangersCannotOpenLinesForAnAgent() public {
        address mallory = makeAddr("mallory");
        _fund(mallory, 5e6);
        vm.prank(mallory);
        vm.expectRevert(Pool.NotAuthorized.selector);
        pool.openStarterLine(agent);
    }

    function test_OwnerCanBeSetBySignatureOnce() public {
        (address bot, uint256 key) = makeAddrAndKey("bot");
        bytes32 h = keccak256(abi.encode(keccak256("OwnerConsent(address agent,address owner,uint256 nonce)"), bot, owner, 0));
        bytes memory sig = _sign(key, h);
        pool.setOwnerWithSig(bot, owner, sig);
        assertEq(pool.ownerOf(bot), owner);
        vm.expectRevert(Pool.BadSignature.selector);
        pool.setOwnerWithSig(bot, owner, sig);
    }

    // ------------------------------------------------------------ sponsor

    function test_VouchNeedsTheOwnersSignature() public {
        _fund(sponsor, 1_000e6);
        bytes memory wrongSigner = _consent(agentKey, agent, 100e6);
        bytes memory good = _consent(ownerKey, agent, 100e6);
        vm.startPrank(sponsor);
        pool.depositSponsorStake(1_000e6);
        vm.expectRevert(Pool.BadSignature.selector);
        pool.vouchLine(agent, 100e6, wrongSigner);
        vm.expectRevert(Pool.BadSignature.selector);
        pool.vouchLine(agent, 200e6, good);
        vm.expectRevert(Pool.BadLimit.selector);
        pool.vouchLine(agent, 501e6, good);
        vm.expectRevert(Pool.BadLimit.selector);
        pool.vouchLine(agent, 24e6, good);
        pool.vouchLine(agent, 100e6, good);
        pool.closeLine(agent);
        vm.expectRevert(Pool.BadSignature.selector); // spent
        pool.vouchLine(agent, 100e6, good);
        vm.stopPrank();
    }

    function test_CancelledConsentIsUseless() public {
        _fund(sponsor, 1_000e6);
        bytes memory sig = _consent(ownerKey, agent, 100e6);
        vm.prank(owner);
        pool.cancelSignatures(agent);
        vm.startPrank(sponsor);
        pool.depositSponsorStake(1_000e6);
        vm.expectRevert(Pool.BadSignature.selector);
        pool.vouchLine(agent, 100e6, sig);
    }

    function test_SponsorEarns80PercentAndProtocol20() public {
        _vouch(100e6);
        uint256 id = _borrow(100e6, 30);
        uint256 stake = pool.convertToAssets(pool.sponsorShares(sponsor));
        uint256 lpValue = pool.maxWithdraw(lp);
        skip(8 days);
        _repay(id);
        skip(8 days);
        assertApproxEqAbs(pool.convertToAssets(pool.sponsorShares(sponsor)) - stake, 0.8e6, 1);
        assertEq(usd.balanceOf(treasury), 0.2e6);
        assertApproxEqAbs(pool.maxWithdraw(lp), lpValue, 1);
    }

    function test_DefaultIsChargedToTheVouchingSponsorAlone() public {
        address other = makeAddr("other sponsor");
        _fund(other, 1_000e6);
        vm.prank(other);
        pool.depositSponsorStake(1_000e6);
        _vouch(500e6);
        uint256 id = _borrow(500e6, 30);
        uint256 lpBefore = pool.convertToAssets(pool.balanceOf(lp));
        _toDefault();
        pool.liquidateDefault(id);

        assertApproxEqAbs(pool.convertToAssets(pool.sponsorShares(other)), 1_000e6, 600_000); // gains part of the fee
        assertGe(pool.convertToAssets(pool.sponsorShares(other)), 1_000e6 - 1);
        assertGe(pool.convertToAssets(pool.balanceOf(lp)), lpBefore);
        vm.prank(sponsor);
        pool.closeLine(agent);
        assertApproxEqAbs(pool.convertToAssets(pool.sponsorShares(sponsor)), 1_000e6 - 505e6, 600_000);
    }

    function test_SponsorCanStopDrawsThenLeave() public {
        _vouch(100e6);
        uint256 id = _borrow(50e6, 7);
        vm.startPrank(sponsor);
        pool.stopLine(agent);
        vm.expectRevert(Pool.LoansOpen.selector);
        pool.closeLine(agent);
        vm.expectRevert(Pool.NotEnoughStake.selector);
        pool.withdrawSponsorStake(950e6);
        pool.withdrawSponsorStake(890e6); // not backing the line
        vm.stopPrank();
        vm.expectRevert(Pool.LineIsStopped.selector);
        _borrow(1e6, 7);
        _repay(id);
        vm.startPrank(sponsor);
        pool.closeLine(agent);
        pool.withdrawSponsorStake(110e6);
    }

    // ------------------------------------------------------------ Tydro

    function test_TydroLineIsHalfOfCollateralAndCappedAt500() public {
        _tydro(100e6);
        assertEq(pool.availableCredit(agent), 50e6);
        vm.expectRevert(Pool.OverLimit.selector);
        _borrow(50e6 + 1, 7);
        vm.prank(owner);
        pool.closeLine(agent);
        assertEq(vault.balanceOf(owner), 100e6);
        _tydro(5_000e6);
        assertEq(pool.availableCredit(agent), 500e6);
    }

    function test_YieldRepaysTheLoanThenTopsUpInference() public {
        _tydro(100e6);
        uint256 id = _borrow(1e6, 30);
        aave.accrue(100);
        (uint256 applied, uint256 credited) = pool.repayFromTydroYield(agent);
        assertApproxEqAbs(applied, 0.9e6, 2_000);
        assertEq(credited, 0);
        assertEq(pool.loanOf(id).principalOwed, 1e6 - applied);
        assertEq(pool.loanOf(id).feeOwed, 10_000);

        aave.accrue(100);
        uint256 before = usd.balanceOf(settlement);
        (applied, credited) = pool.repayFromTydroYield(agent);
        assertEq(uint8(pool.loanOf(id).status), uint8(Pool.Status.Repaid));
        assertGt(credited, 0.7e6);
        assertEq(usd.balanceOf(settlement) - before, credited);

        vm.prank(owner);
        pool.closeLine(agent);
        assertEq(vault.balanceOf(owner), 100e6);
    }

    function test_OutsidersCannotDivertALinesYield() public {
        _tydro(100e6);
        _borrow(10e6, 30);
        aave.accrue(100);
        address escrow = address(pool.lineOf(agent).escrow);
        uint256 before = usd.balanceOf(settlement);
        vault.harvestYield(escrow);
        assertEq(usd.balanceOf(settlement), before);
        (uint256 applied,) = pool.repayFromTydroYield(agent);
        assertGt(applied, 0.89e6);
        vm.expectRevert(TydroEscrow.NotCreditPool.selector);
        TydroEscrow(escrow).send(vault, address(this), 1);
        vm.expectRevert(TydroEscrow.NotCreditPool.selector);
        TydroEscrow(escrow).redeem(1, address(this));
    }

    function test_TydroDefaultSellsOnlyThatLinesCollateral() public {
        address other = makeAddr("depositor");
        _fund(other, 300e6);
        vm.prank(other);
        vault.deposit(300e6, other);
        _tydro(100e6);
        uint256 id = _borrow(50e6, 30);
        _toDefault();
        pool.liquidateDefault(id);
        vm.prank(owner);
        pool.closeLine(agent);
        assertEq(vault.balanceOf(owner), 100e6 - 50.5e6);
        assertEq(vault.balanceOf(other), 300e6);
        vm.prank(other);
        vault.withdraw(300e6, other, other);
        assertEq(usd.balanceOf(other), 300e6);
    }

    /// Liquidation waits, rather than losing money, while Tydro has nothing to pay out.
    function test_TydroIlliquidityDelaysLiquidation() public {
        _tydro(100e6);
        uint256 id = _borrow(50e6, 30);
        uint256 price = _price();
        _toDefault();
        uint256 snapshot = vm.snapshotState();
        aave.borrowAll();
        vm.expectRevert();
        pool.liquidateDefault(id);
        assertEq(_price(), price);
        vm.revertToState(snapshot);
        pool.liquidateDefault(id);
    }

    // ------------------------------------------------------------ seats

    function _seat() internal {
        vlm.mint(owner, T2);
        vm.startPrank(owner);
        vlm.approve(address(seat), T2);
        seat.stake(agent);
        vm.stopPrank();
    }

    function _toSeat() internal {
        _reserve(100e6);
        _starter();
        _qualify(1, 5e6);
        vm.prank(owner);
        pool.closeLine(agent);
        _seat();
    }

    function test_SeatNeedsARecordThenGrowsTo100() public {
        _reserve(100e6);
        vlm.mint(owner, T2);
        vm.startPrank(owner);
        vlm.approve(address(seat), T2);
        vm.expectRevert(InkVellumSeatVault.NotQualified.selector);
        seat.stake(agent);
        vm.stopPrank();
        _starter();
        _qualify(1, 5e6);
        vm.startPrank(owner);
        pool.closeLine(agent);
        seat.stake(agent);
        assertEq(pool.availableCredit(agent), 50e6);
        vm.expectRevert(InkVellumSeatVault.NotQualified.selector);
        seat.upgrade(agent);
        vm.stopPrank();
        _qualify(3, 25e6);
        vm.prank(owner);
        seat.upgrade(agent);
        assertEq(pool.availableCredit(agent), 100e6);
        assertEq(vlm.balanceOf(address(seat)), T2);
        vm.prank(owner);
        seat.unstake(agent);
        assertEq(vlm.balanceOf(owner), T2);
        assertEq(pool.reserveFree(), 100e6);
    }

    function test_SeatDefaultSlashesStakeAndReserveNotLenders() public {
        _toSeat();
        skip(7 days);
        uint256 a = _borrow(30e6, 30);
        uint256 b = _borrow(20e6, 30);
        vm.prank(owner);
        vm.expectRevert(Pool.LoansOpen.selector);
        seat.unstake(agent);
        uint256 assets = pool.totalAssets();
        _toDefault();
        pool.liquidateDefault(a);
        assertEq(vlm.balanceOf(treasury), T1);
        assertEq(vlm.balanceOf(address(seat)), 0);
        pool.liquidateDefault(b);
        assertEq(pool.totalAssets(), assets);
        assertEq(pool.reserveFree(), 50e6);
        vm.startPrank(owner);
        seat.unstake(agent);
        assertEq(vlm.balanceOf(owner), T2 - T1); // nothing left to take back
        vm.expectRevert(InkVellumSeatVault.NotQualified.selector);
        seat.stake(agent);
    }

    function test_OnlyTheRightContractsMoveSeats() public {
        vm.expectRevert(Pool.NotAuthorized.selector);
        pool.setSeatLine(agent, owner, 50e6);
        vm.expectRevert(Pool.NotAuthorized.selector);
        pool.closeSeatLine(agent);
        vm.expectRevert(InkVellumSeatVault.NotAuthorized.selector);
        seat.slash(agent);
        vm.expectRevert(InkVellumSeatVault.NotAuthorized.selector);
        seat.unstake(agent);
    }

    // ------------------------------------------------------------ defaults, lenders, owner

    function test_GraceEndsExactlyThreeDaysAfterDue() public {
        _starter();
        uint256 id = _borrow(5e6, 7);
        vm.warp(pool.loanOf(id).dueAt + 3 days);
        vm.expectRevert(Pool.NotDefaultedYet.selector);
        pool.liquidateDefault(id);
        uint256 snapshot = vm.snapshotState();
        _repay(id); // still fine at the last second
        assertEq(pool.qualifiedLoans(agent), 1);
        vm.revertToState(snapshot);
        skip(1);
        pool.liquidateDefault(id);
        vm.expectRevert(Pool.LoanNotOpen.selector);
        pool.liquidateDefault(id);
        vm.expectRevert(Pool.LoanNotOpen.selector);
        pool.repay(id);
    }

    function test_FeesCannotBeSnipedByALastMinuteDeposit() public {
        _starter();
        uint256 id = _borrow(5e6, 30);
        address sniper = makeAddr("sniper");
        _fund(sniper, 1_000_000e6);
        vm.startPrank(sniper);
        uint256 shares = pool.deposit(1_000_000e6, sniper);
        vm.stopPrank();
        _repay(id);
        vm.startPrank(sniper);
        pool.redeem(shares, sniper, sniper);
        assertLe(usd.balanceOf(sniper), 1_000_000e6);
    }

    function test_LendersCannotWithdrawLentMoneyButGetItBack() public {
        _tydro(1_000e6);
        vm.prank(lp);
        pool.withdraw(9_600e6, lp, lp);
        uint256 id = _borrow(400e6, 30);
        assertEq(pool.maxWithdraw(lp), 0);
        _repay(id);
        skip(7 days);
        vm.startPrank(lp);
        pool.redeem(pool.balanceOf(lp), lp, lp);
        assertApproxEqAbs(usd.balanceOf(lp), 10_000e6 + 3.2e6, 100);
    }

    function test_ReserveAndAdminPowers() public {
        _reserve(50e6);
        vm.startPrank(admin);
        vm.expectRevert(Pool.NotEnoughReserve.selector);
        pool.withdrawReserve(50e6 + 1);
        pool.withdrawReserve(50e6);
        vm.expectRevert(Pool.AlreadySet.selector);
        pool.setSeatVault(address(1));
        vm.expectRevert(Pool.ZeroAddress.selector);
        pool.setAddresses(address(0), treasury);
        vm.stopPrank();
        vm.expectRevert();
        pool.withdrawReserve(0);
        vm.expectRevert();
        pool.setAddresses(address(1), address(1));
    }

    function test_DonationsDoNotMoveThePrice() public {
        uint256 price = _price();
        usd.mint(address(pool), 1_000e6);
        assertEq(_price(), price);
    }

    // ------------------------------------------------------------ fuzz: lenders never lose

    function testFuzz_SponsorDefaultNeverCostsLenders(uint256 limit, uint256 drawn, uint256 term) public {
        limit = bound(limit, 25e6, 500e6);
        drawn = bound(drawn, 1e6, limit);
        _vouch(limit);
        uint256 price = _price();
        uint256 id = _borrow(drawn, bound(term, 1, 30));
        _toDefault();
        pool.liquidateDefault(id);
        assertGe(_price(), price);
        vm.prank(sponsor);
        pool.closeLine(agent);
    }

    function testFuzz_TenLoansFitTheSponsorsLock(uint256 seed) public {
        _vouch(500e6);
        uint256[10] memory ids;
        for (uint256 i; i < 10; ++i) ids[i] = _borrow(bound(uint256(keccak256(abi.encode(seed, i))), 1e6, 50e6), 30);
        vm.expectRevert();
        _borrow(1e6, 7);
        _toDefault();
        uint256 price = _price();
        for (uint256 i; i < 10; ++i) {
            pool.liquidateDefault(ids[(i + seed % 10) % 10]);
            assertGe(_price(), price);
            price = _price();
        }
    }

    function testFuzz_TydroDefaultNeverCostsLenders(uint256 collateral, uint256 growth) public {
        collateral = bound(collateral, 2e6, 5_000e6);
        _tydro(collateral);
        uint256 price = _price();
        uint256 id = _borrow(pool.availableCredit(agent), 30);
        aave.accrue(bound(growth, 0, 500));
        _toDefault();
        pool.liquidateDefault(id);
        assertGe(_price(), price);
        vm.prank(owner);
        pool.closeLine(agent);
        assertGe(vault.balanceOf(owner), collateral * 49 / 100);
    }
}

contract CreditReentrancyTest is CreditBase {
    HookUSD hook;

    function setUp() public {
        hook = new HookUSD();
        _deploy(hook);
        _tydro(100e6);
    }

    function _assertBlocked() private view {
        assertEq(bytes4(hook.result()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
    }

    function test_CannotReenter() public {
        hook.arm(address(pool), abi.encodeCall(pool.repayFromTydroYield, (agent)));
        uint256 id = _borrow(10e6, 7);
        _assertBlocked();

        _fund(agent, 100e6);
        hook.arm(address(pool), abi.encodeCall(pool.repay, (id)));
        vm.prank(agent);
        pool.repay(id);
        _assertBlocked();

        hook.arm(address(pool), abi.encodeCall(pool.deposit, (0, lp)));
        vm.prank(lp);
        pool.withdraw(1e6, lp, lp);
        _assertBlocked();

        id = _borrow(10e6, 7);
        _toDefault();
        hook.arm(address(pool), abi.encodeCall(pool.liquidateDefault, (id)));
        pool.liquidateDefault(id);
        _assertBlocked();
    }
}

/// @dev Any order of draws, repayments, defaults, line changes, lender flows, interest and time.
contract CreditHandler is CreditBase {
    address[4] public agents;
    uint256[4] keys;
    uint256[] ids;
    uint256 public worstPrice;
    uint256 public liquidations;
    uint256 public draws;

    constructor() {
        _deploy(new MockUSD());
        for (uint256 i; i < 4; ++i) (agents[i], keys[i]) = makeAddrAndKey(string(abi.encode("agent", i)));
        _reserve(500e6);
        _fund(sponsor, 1_000_000e6);
        worstPrice = _price();
    }

    modifier tracked() {
        _;
        uint256 price = _price();
        assertGe(price, worstPrice, "lender share price fell");
        worstPrice = price;
    }

    function open(uint256 who, uint256 kind, uint256 amount) external tracked {
        address a = agents[who % 4];
        if (pool.lineOf(a).kind != Pool.Kind.None) return;
        kind %= 4;
        if (kind == 0) {
            _fund(a, 5e6);
            vm.prank(a);
            pool.openStarterLine(a);
        } else if (kind == 1) {
            uint256 limit = bound(amount, 25e6, 500e6);
            bytes memory sig = _consent(keys[who % 4], a, limit);
            vm.startPrank(sponsor);
            pool.depositSponsorStake(limit + limit / 100 + 100);
            pool.vouchLine(a, limit, sig);
            vm.stopPrank();
        } else if (kind == 2) {
            amount = bound(amount, 2e6, 2_000e6);
            _fund(a, amount);
            vm.startPrank(a);
            vault.deposit(amount, a);
            vault.approve(address(pool), amount);
            pool.openTydroLine(a, amount);
            vm.stopPrank();
        } else if (pool.qualifiedLoans(a) != 0 && pool.hasCleanRecord(a) && pool.reserveFree() >= 50e6) {
            (,, uint8 tier,,) = seat.seats(a);
            if (tier != 0) return;
            vlm.mint(a, T1);
            vm.startPrank(a);
            vlm.approve(address(seat), T1);
            seat.stake(a);
            vm.stopPrank();
        }
    }

    function borrow(uint256 who, uint256 amount, uint256 term) external tracked {
        address a = agents[who % 4];
        uint256 available = pool.availableCredit(a);
        if (available == 0) return;
        vm.prank(a);
        ids.push(pool.borrowForInference(a, bound(amount, 1e6, available), bound(term, 1, 30)));
        ++draws;
    }

    function repay(uint256 pick) external tracked {
        if (ids.length == 0) return;
        uint256 id = ids[pick % ids.length];
        if (pool.loanOf(id).status != Pool.Status.Open) return;
        _fund(address(this), 510e6);
        usd.approve(address(pool), type(uint256).max);
        pool.repay(id);
    }

    /// Everything overdue is liquidated. This must never revert.
    function liquidate() external tracked {
        for (uint256 i; i < ids.length; ++i) {
            Pool.Loan memory loan = pool.loanOf(ids[i]);
            if (loan.status != Pool.Status.Open || block.timestamp <= loan.dueAt + 3 days) continue;
            pool.liquidateDefault(ids[i]);
            ++liquidations;
        }
    }

    function close(uint256 who) external tracked {
        address a = agents[who % 4];
        Pool.Line memory line = pool.lineOf(a);
        if (line.kind == Pool.Kind.None || pool.openLoansOf(a).length != 0) return;
        if (line.kind == Pool.Kind.Starter && block.timestamp < line.openedAt + 4 days) return;
        vm.prank(a);
        if (line.kind == Pool.Kind.Seat) seat.unstake(a);
        else pool.closeLine(a);
    }

    function raise(uint256 who) external tracked {
        address a = agents[who % 4];
        Pool.Line memory line = pool.lineOf(a);
        if (line.kind != Pool.Kind.Starter || line.stopped || line.limit != 5e6 || pool.reserveFree() < 20e6) return;
        if (pool.qualifiedLoans(a) < 3 || !pool.hasCleanRecord(a) || block.timestamp < pool.enrolledAt(a) + 14 days) return;
        vm.prank(a);
        pool.upgradeStarterLine(a);
    }

    function harvest(uint256 who) external tracked {
        address a = agents[who % 4];
        if (pool.lineOf(a).kind == Pool.Kind.Tydro) pool.repayFromTydroYield(a);
    }

    function lend(uint256 amount) external tracked {
        amount = bound(amount, 1, 1_000e6);
        _fund(lp, amount);
        vm.prank(lp);
        pool.deposit(amount, lp);
    }

    function unlend(uint256 amount) external tracked {
        amount = bound(amount, 0, pool.maxWithdraw(lp));
        vm.prank(lp);
        pool.withdraw(amount, lp, lp);
    }

    function interest(uint256 bps) external tracked {
        aave.accrue(bound(bps, 0, 50));
    }

    function pass(uint256 time) external tracked {
        skip(bound(time, 1 hours, 12 days));
    }

    function check() external view {
        uint256 held = pool.idleAssets() + pool.reserveFree();
        uint256 outstanding;
        for (uint256 i; i < 4; ++i) {
            Pool.Line memory line = pool.lineOf(agents[i]);
            held += line.bond + line.reserve;
            outstanding += line.outstanding;
            if (line.kind == Pool.Kind.Starter || line.kind == Pool.Kind.Seat) {
                assertGe(uint256(line.bond) + line.reserve, line.outstanding, "unbacked line");
            } else if (line.kind == Pool.Kind.Tydro) {
                assertGe(line.shares, line.outstanding, "unbacked Tydro line");
                assertGe(vault.balanceOf(address(line.escrow)), line.shares);
            } else if (line.kind == Pool.Kind.Sponsor) {
                assertGe(pool.convertToAssets(line.shares), line.outstanding, "unbacked sponsor line");
            }
        }
        assertEq(usd.balanceOf(address(pool)), held, "cash does not match the books");
        assertEq(pool.lent(), outstanding, "loans do not match the books");
    }
}

contract CreditInvariantTest is Test {
    CreditHandler handler;

    function setUp() public {
        handler = new CreditHandler();
        bytes4[] memory s = new bytes4[](11);
        s[0] = CreditHandler.open.selector;
        s[1] = CreditHandler.borrow.selector;
        s[2] = CreditHandler.repay.selector;
        s[3] = CreditHandler.liquidate.selector;
        s[4] = CreditHandler.close.selector;
        s[5] = CreditHandler.raise.selector;
        s[6] = CreditHandler.harvest.selector;
        s[7] = CreditHandler.lend.selector;
        s[8] = CreditHandler.unlend.selector;
        s[9] = CreditHandler.interest.selector;
        s[10] = CreditHandler.pass.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector(address(handler), s));
    }

    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: default.invariant.depth = 200
    /// forge-config: default.invariant.runs = 64
    function invariant_LendersNeverLoseAndEveryLineIsBacked() public view {
        handler.check();
    }
}
