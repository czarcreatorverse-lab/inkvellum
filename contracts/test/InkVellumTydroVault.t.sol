// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {InkVellumTydroVault} from "../src/InkVellumTydroVault.sol";
import {MockPool, MockUSD} from "./MockAave.sol";

contract VaultTest is Test {
    MockUSD usd;
    MockPool pool;
    InkVellumTydroVault vault;

    address owner = makeAddr("owner");
    address treasury = makeAddr("treasury");
    address feeTo = makeAddr("feeTo");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    uint256 constant MAX = 1e15; // $1B

    function setUp() public {
        usd = new MockUSD();
        pool = new MockPool(usd);
        vault = new InkVellumTydroVault(usd, pool, owner, treasury, feeTo);
        usd.mint(address(this), 10_000);
        usd.approve(address(vault), 10_000);
        vault.seedBuffer(10_000);
    }

    function _deposit(address user, uint256 amount) internal {
        usd.mint(user, amount);
        vm.startPrank(user);
        usd.approve(address(vault), amount);
        vault.deposit(amount, user);
        vm.stopPrank();
    }

    function _withdrawAll(address user) internal returns (uint256 got) {
        uint256 before = usd.balanceOf(user);
        uint256 principal = vault.balanceOf(user);
        vm.prank(user);
        vault.withdraw(principal, user, user);
        got = usd.balanceOf(user) - before;
    }

    function test_SuppliesEverythingToTydro() public {
        _deposit(alice, 1_000e6);
        assertEq(usd.balanceOf(address(vault)), 0);
        assertEq(vault.totalAssets(), 1_000e6);
    }

    function test_HarvestSplitsYieldAndLeavesPrincipal() public {
        _deposit(alice, 1_000e6);
        pool.accrue(100);
        uint256 pending = vault.pendingYield(alice);
        assertApproxEqAbs(pending, 10e6, 10_000);

        vm.expectEmit(address(vault));
        emit InkVellumTydroVault.InferenceCreditFunded(alice, pending - pending / 10, pending / 10);
        (uint256 net, uint256 fee) = vault.harvestYield(alice);

        assertEq(net + fee, pending);
        assertEq(usd.balanceOf(treasury), net);
        assertEq(usd.balanceOf(feeTo), fee);
        assertEq(_withdrawAll(alice), 1_000e6);
    }

    function test_ZeroYieldIsANoOp() public {
        (uint256 net, uint256 fee) = vault.harvestYield(alice);
        assertEq(net + fee, 0);
        _deposit(alice, 5e6);
        vault.harvestYield(alice);
        uint256 before = usd.balanceOf(treasury);
        vault.harvestYield(alice);
        assertEq(usd.balanceOf(treasury), before);
    }

    function test_LateDepositorEarnsNothingFromThePast() public {
        _deposit(alice, 1_000e6);
        pool.accrue(100);
        _deposit(bob, 1_000_000e6);
        assertEq(vault.pendingYield(bob), 0);
        assertApproxEqAbs(vault.pendingYield(alice), 10e6, 10_000);
    }

    function test_YieldSurvivesWithdrawalAndStaysWithItsEarnerOnTransfer() public {
        _deposit(alice, 1_000e6);
        pool.accrue(100);
        vm.prank(alice);
        vault.transfer(bob, 1_000e6);
        assertEq(vault.pendingYield(bob), 0);
        assertEq(_withdrawAll(bob), 1_000e6);
        (uint256 net,) = vault.harvestYield(alice);
        assertApproxEqAbs(net, 9e6, 10_000);
    }

    function test_LossStopsHarvestsBeforePrincipal() public {
        _deposit(alice, 1_000e6);
        pool.accrue(100);
        vault.pendingYield(alice);
        pool.lose(200);
        vault.harvestYield(alice);
        assertEq(usd.balanceOf(treasury), 0);
    }

    function test_MaxWithdrawReflectsTydroLiquidity() public {
        _deposit(alice, 1_000e6);
        pool.borrowAll();
        assertEq(vault.maxWithdraw(alice), 0);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, alice, 1, 0));
        vault.withdraw(1, alice, alice);
    }

    function test_NobodyCanWithdrawForAnother() public {
        _deposit(alice, 1_000e6);
        vm.prank(bob);
        vm.expectRevert();
        vault.withdraw(1, bob, alice);
        vm.prank(owner);
        vm.expectRevert();
        vault.withdraw(1, owner, alice);
    }

    function test_OwnerPowersAreCappedAndExclusive() public {
        vm.startPrank(owner);
        vault.setFee(2_000);
        vm.expectRevert(InkVellumTydroVault.FeeTooHigh.selector);
        vault.setFee(2_001);
        vm.expectRevert(InkVellumTydroVault.ZeroAddress.selector);
        vault.setRecipients(address(0), feeTo);
        vm.stopPrank();

        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.setFee(0);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.setRecipients(alice, alice);
    }

    function test_RejectsUnlistedAsset() public {
        MockUSD other = new MockUSD();
        vm.expectRevert(InkVellumTydroVault.AssetNotListed.selector);
        new InkVellumTydroVault(other, pool, owner, treasury, feeTo);
    }

    function testFuzz_PrincipalAlwaysComesBackInFull(uint256 a, uint256 b, uint256 growth, bool harvest) public {
        a = bound(a, 1, MAX);
        b = bound(b, 1, MAX);
        growth = bound(growth, 0, 5_000);
        _deposit(alice, a);
        _deposit(bob, b);
        pool.accrue(growth);
        if (harvest) {
            vault.harvestYield(alice);
            vault.harvestYield(bob);
        }
        assertEq(_withdrawAll(alice), a);
        assertEq(_withdrawAll(bob), b);
    }

    /// Regression: per-accrual rounding once let holders accrue one unit more than was assigned.
    function test_HarvestSurvivesRepeatedRounding() public {
        _deposit(alice, 25_051);
        _deposit(bob, 3_057);
        for (uint256 i; i < 50; ++i) {
            pool.accrue(1);
            vault.harvestYield(i % 2 == 0 ? alice : bob);
        }
        assertEq(_withdrawAll(alice), 25_051);
        assertEq(_withdrawAll(bob), 3_057);
    }

    function testFuzz_YieldIsProRata(uint256 a, uint256 b) public {
        a = bound(a, 1e6, MAX);
        b = bound(b, 1e6, MAX);
        _deposit(alice, a);
        _deposit(bob, b);
        pool.accrue(500);
        // The seeded buffer earns too, hence the small absolute tolerance.
        assertApproxEqAbs(vault.pendingYield(alice), a / 20, 12_000);
        assertApproxEqAbs(vault.pendingYield(bob), b / 20, 12_000);
    }

    function testFuzz_FeeNeverExceedsItsShare(uint256 amount, uint256 fee, uint256 growth) public {
        fee = bound(fee, 0, 2_000);
        vm.prank(owner);
        vault.setFee(fee);
        _deposit(alice, bound(amount, 1, MAX));
        pool.accrue(bound(growth, 0, 5_000));
        (uint256 net, uint256 taken) = vault.harvestYield(alice);
        assertLe(taken * 10_000, (net + taken) * fee);
    }
}

/// @dev Random deposits, withdrawals, transfers, harvests and interest, in any order.
contract Handler is Test {
    InkVellumTydroVault vault;
    MockPool pool;
    MockUSD usd;
    address[3] users = [address(0xA1), address(0xA2), address(0xA3)];
    uint256 public principal;

    constructor(InkVellumTydroVault v, MockPool p, MockUSD u) {
        (vault, pool, usd) = (v, p, u);
    }

    function deposit(uint256 who, uint256 amount) external {
        address user = users[who % 3];
        amount = bound(amount, 1, 10 ** (1 + amount % 13)); // dust as often as whales
        usd.mint(user, amount);
        vm.startPrank(user);
        usd.approve(address(vault), amount);
        vault.deposit(amount, user);
        vm.stopPrank();
        principal += amount;
    }

    function withdraw(uint256 who, uint256 amount) external {
        address user = users[who % 3];
        amount = bound(amount, 0, vault.balanceOf(user));
        vm.prank(user);
        vault.withdraw(amount, user, user);
        principal -= amount;
    }

    function transfer(uint256 from, uint256 to, uint256 amount) external {
        address user = users[from % 3];
        amount = bound(amount, 0, vault.balanceOf(user));
        vm.prank(user);
        vault.transfer(users[to % 3], amount);
    }

    function harvest(uint256 who) external {
        vault.harvestYield(users[who % 3]);
    }

    function accrue(uint256 bps) external {
        pool.accrue(bound(bps, 0, 100));
    }
}

contract VaultInvariantTest is Test {
    MockPool pool;
    InkVellumTydroVault vault;
    Handler handler;

    function setUp() public {
        MockUSD usd = new MockUSD();
        pool = new MockPool(usd);
        vault = new InkVellumTydroVault(usd, pool, address(1), address(2), address(3));
        usd.mint(address(this), 10_000);
        usd.approve(address(vault), 10_000);
        vault.seedBuffer(10_000);
        handler = new Handler(vault, pool, usd);
        targetContract(address(handler));
    }

    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_PrincipalIsAlwaysCovered() public view {
        assertEq(vault.totalSupply(), handler.principal());
        assertGe(pool.balanceOf(address(vault)), vault.totalSupply());
    }
}
