// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IAavePool} from "../src/IAavePool.sol";
import {InkVellumTydroVault} from "../src/InkVellumTydroVault.sol";

/// @notice Do not run on mainnet before an audit. One vault per asset; seeds the rounding buffer ($0.01).
contract Deploy is Script {
    using SafeERC20 for IERC20;

    function run() external returns (InkVellumTydroVault vault) {
        address asset = vm.envAddress("VAULT_ASSET");
        vm.startBroadcast();
        vault = new InkVellumTydroVault(
            IERC20Metadata(asset),
            IAavePool(0x2816cf15F6d2A220E789aA011D5EE4eB6c47FEbA),
            vm.envAddress("VAULT_OWNER"),
            vm.envAddress("VAULT_CREDIT_TREASURY"),
            vm.envAddress("VAULT_FEE_RECIPIENT")
        );
        IERC20(asset).forceApprove(address(vault), 10_000);
        vault.seedBuffer(10_000);
        vm.stopBroadcast();
    }
}
