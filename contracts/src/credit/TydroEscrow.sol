// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {InkVellumTydroVault} from "../InkVellumTydroVault.sol";

/// @notice Holds one Tydro line's vault shares. The vault tracks yield per holder, so giving each
/// line its own holder keeps its yield and collateral apart from every other line's.
contract TydroEscrow {
    using SafeERC20 for IERC20;

    address private immutable _creditPool;
    InkVellumTydroVault private immutable _vault;

    error NotCreditPool();

    modifier onlyCreditPool() {
        if (msg.sender != _creditPool) revert NotCreditPool();
        _;
    }

    constructor(InkVellumTydroVault vault) {
        _creditPool = msg.sender;
        _vault = vault;
        vault.setYieldReceiver(address(this));
    }

    /// @notice Turns vault shares back into USDC. Reverts while Tydro cannot pay.
    function redeem(uint256 assets, address to) external onlyCreditPool {
        _vault.withdraw(assets, to, address(this));
    }

    function send(IERC20 token, address to, uint256 amount) external onlyCreditPool {
        token.safeTransfer(to, amount);
    }
}
