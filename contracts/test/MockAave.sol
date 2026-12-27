// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IAavePool} from "../src/IAavePool.sol";

contract MockUSD is ERC20("Mock USD", "mUSD") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Index-based like Aave, always rounding against the depositor (the worst case for the vault).
contract MockPool is IAavePool {
    using Math for uint256;

    uint256 constant RAY = 1e27;
    MockUSD public immutable token;
    uint256 public index = 1.03e27 + 7;
    mapping(address => uint256) public scaled;

    constructor(MockUSD token_) {
        token = token_;
    }

    /// The pool doubles as its own aToken.
    function balanceOf(address user) public view returns (uint256) {
        return scaled[user].mulDiv(index, RAY);
    }

    function supply(address, uint256 amount, address onBehalfOf, uint16) external {
        require(amount != 0, "INVALID_AMOUNT");
        token.transferFrom(msg.sender, address(this), amount);
        scaled[onBehalfOf] += amount.mulDiv(RAY, index);
    }

    function withdraw(address, uint256 amount, address to) external returns (uint256) {
        require(amount != 0, "INVALID_AMOUNT");
        require(amount <= balanceOf(msg.sender), "NOT_ENOUGH_BALANCE");
        scaled[msg.sender] -= Math.min(scaled[msg.sender], amount.mulDiv(RAY, index, Math.Rounding.Ceil));
        token.transfer(to, amount);
        return amount;
    }

    function getReserveData(address asset) external view returns (ReserveData memory r) {
        if (asset == address(token)) r.aTokenAddress = address(this);
    }

    function accrue(uint256 bps) external {
        uint256 owed = token.balanceOf(address(this)).mulDiv(bps, 10_000) + 10;
        index += index.mulDiv(bps, 10_000);
        token.mint(address(this), owed);
    }

    function lose(uint256 bps) external {
        index -= index.mulDiv(bps, 10_000);
    }

    function borrowAll() external {
        token.transfer(address(0xB0), token.balanceOf(address(this)));
    }
}
