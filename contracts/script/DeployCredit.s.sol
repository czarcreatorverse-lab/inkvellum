// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {IERC20, IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {VellumTydroVault} from "../src/VellumTydroVault.sol";
import {VellumCreditPool} from "../src/credit/VellumCreditPool.sol";
import {VellumSeatVault} from "../src/credit/VellumSeatVault.sol";

/// @notice Do not run on mainnet before an audit. Deploy the USDC vault first (Deploy.s.sol).
/// The pool's owner must then call `setSeatVault` with the seat vault's address, if there is one.
contract DeployCredit is Script {
    function run() external returns (VellumCreditPool pool, VellumSeatVault seats) {
        address owner = vm.envAddress("CREDIT_OWNER");
        address treasury = vm.envAddress("CREDIT_TREASURY");
        address vlm = vm.envOr("VLM_TOKEN_ADDRESS", address(0));
        vm.startBroadcast();
        pool = new VellumCreditPool(
            IERC20Metadata(0x2D270e6886d130D724215A266106e6832161EAEd),
            VellumTydroVault(vm.envAddress("TYDRO_VAULT_ADDRESS")),
            owner,
            vm.envAddress("PAY_TO_ADDRESS"),
            treasury
        );
        if (vlm != address(0)) {
            seats = new VellumSeatVault(
                IERC20(vlm), pool, owner, treasury, vm.envUint("SEAT_T1_STAKE"), vm.envUint("SEAT_T2_STAKE")
            );
        }
        vm.stopBroadcast();
    }
}
