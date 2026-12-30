// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {IERC20, IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {InkVellumTydroVault} from "../src/InkVellumTydroVault.sol";
import {InkVellumCreditPool} from "../src/credit/InkVellumCreditPool.sol";
import {InkVellumSeatVault} from "../src/credit/InkVellumSeatVault.sol";

/// @notice Do not run on mainnet before an audit. Deploy the USDC vault first (Deploy.s.sol).
/// The pool's owner must then call `setSeatVault` with the seat vault's address, if there is one.
contract DeployCredit is Script {
    function run() external returns (InkVellumCreditPool pool, InkVellumSeatVault seats) {
        address owner = vm.envAddress("CREDIT_OWNER");
        address treasury = vm.envAddress("CREDIT_TREASURY");
        address vlm = vm.envOr("VLM_TOKEN_ADDRESS", address(0));
        vm.startBroadcast();
        pool = new InkVellumCreditPool(
            IERC20Metadata(0x2D270e6886d130D724215A266106e6832161EAEd),
            InkVellumTydroVault(vm.envAddress("TYDRO_VAULT_ADDRESS")),
            owner,
            vm.envAddress("PAY_TO_ADDRESS"),
            treasury
        );
        if (vlm != address(0)) {
            seats = new InkVellumSeatVault(
                IERC20(vlm), pool, owner, treasury, vm.envUint("SEAT_T1_STAKE"), vm.envUint("SEAT_T2_STAKE")
            );
        }
        vm.stopBroadcast();
    }
}
