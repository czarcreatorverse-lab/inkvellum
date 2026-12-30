// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IAavePool} from "../src/IAavePool.sol";
import {InkVellumTydroVault} from "../src/InkVellumTydroVault.sol";
import {InkVellumCreditPool} from "../src/credit/InkVellumCreditPool.sol";

interface IAaveAdmin {
    struct ReserveConfigurationMap {
        uint256 data;
    }

    function ADDRESSES_PROVIDER() external view returns (address);
    function getPoolConfigurator() external view returns (address);
    function getConfiguration(address asset) external view returns (uint256);
    function setConfiguration(address asset, ReserveConfigurationMap calldata configuration) external;
}

/// @notice Runs against live Tydro state. Skipped unless INK_FORK_URL is set.
contract InkForkTest is Test {
    using SafeERC20 for IERC20;

    IAavePool constant POOL = IAavePool(0x2816cf15F6d2A220E789aA011D5EE4eB6c47FEbA);

    function test_Usdc() public {
        _roundTrip(0x2D270e6886d130D724215A266106e6832161EAEd);
    }

    function test_Usdt0() public {
        _roundTrip(0x0200C29006150606B650577BBE7B6248F58470c1);
    }

    /// A Tydro-backed line on live USDC: draw, repay part from yield, default, liquidate.
    function test_TydroCreditLine() public {
        _fork();
        address asset = 0x2D270e6886d130D724215A266106e6832161EAEd;
        _liftSupplyCap(asset);
        IERC20 usdc = IERC20(asset);
        InkVellumTydroVault vault =
            new InkVellumTydroVault(IERC20Metadata(asset), POOL, address(this), address(0xC4ED17), address(0xFEE));
        InkVellumCreditPool credit =
            new InkVellumCreditPool(IERC20Metadata(asset), vault, address(this), address(0xC4ED17), address(0xFEE));
        deal(asset, address(this), 3_000e6);
        usdc.forceApprove(address(vault), type(uint256).max);
        usdc.forceApprove(address(credit), type(uint256).max);
        vault.seedBuffer(10_000);
        vault.deposit(1_000e6, address(this));
        credit.deposit(1_000e6, address(0xCAFE));
        vault.approve(address(credit), 1_000e6);
        credit.openTydroLine(address(this), 1_000e6);
        uint256 id = credit.borrowForInference(address(this), 500e6, 7);
        assertEq(usdc.balanceOf(address(0xC4ED17)), 500e6);

        skip(10 days);
        (uint256 applied,) = credit.repayFromTydroYield(address(this));
        assertGt(applied, 0);
        skip(1);
        credit.liquidateDefault(id);
        skip(7 days);
        assertGt(credit.maxWithdraw(address(0xCAFE)), 1_000e6);
        credit.closeLine(address(this));
        assertApproxEqAbs(vault.balanceOf(address(this)), 500e6 + applied, 2e6);
    }

    function _fork() private {
        string memory url = vm.envOr("INK_FORK_URL", string(""));
        vm.skip(bytes(url).length == 0);
        vm.createSelectFork(url);
    }

    /// The live USD₮0 market is often full, which would fail the deposit for reasons unrelated to the vault.
    /// Clears the cap on the fork only; Aave v3 keeps it in bits 116-151, and 0 means no cap.
    function _liftSupplyCap(address asset) private {
        IAaveAdmin pool = IAaveAdmin(address(POOL));
        uint256 uncapped = pool.getConfiguration(asset) & ~(((uint256(1) << 36) - 1) << 116);
        vm.prank(IAaveAdmin(pool.ADDRESSES_PROVIDER()).getPoolConfigurator());
        pool.setConfiguration(asset, IAaveAdmin.ReserveConfigurationMap(uncapped));
    }

    function _roundTrip(address asset) private {
        _fork();
        _liftSupplyCap(asset);

        InkVellumTydroVault vault =
            new InkVellumTydroVault(IERC20Metadata(asset), POOL, address(this), address(0xC4ED17), address(0xFEE));
        deal(asset, address(this), 1_010e6);
        IERC20(asset).forceApprove(address(vault), type(uint256).max);
        vault.seedBuffer(10_000);
        vault.deposit(1_000e6, address(this));

        vm.warp(block.timestamp + 30 days);
        (uint256 net, uint256 fee) = vault.harvestYield(address(this));
        assertGt(net, 0);
        assertApproxEqAbs(fee, (net + fee) / 10, 1);

        uint256 before = IERC20(asset).balanceOf(address(this));
        vault.withdraw(1_000e6, address(this), address(this));
        assertEq(IERC20(asset).balanceOf(address(this)) - before, 1_000e6);
    }
}
