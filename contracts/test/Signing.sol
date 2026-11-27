// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";

/// @dev Builds EIP-3009 `ReceiveWithAuthorization` signatures, the same way a wallet would.
library Signing {
    bytes32 internal constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    struct Auth {
        address from;
        address to;
        uint256 value;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
    }

    function signReceive(Vm vm, uint256 pk, bytes32 domainSeparator, Auth memory a)
        internal
        pure
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 structHash = keccak256(
            abi.encode(RECEIVE_TYPEHASH, a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce)
        );
        return vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash)));
    }

    /// @dev Builds EIP-712 `InvoiceQuote` signatures for InvoicePay, the same way a
    ///      merchant wallet would. `domainSeparator` is InvoicePay's (name "InvoicePay",
    ///      version "1"), NOT the token's.
    bytes32 internal constant QUOTE_TYPEHASH = keccak256(
        "InvoiceQuote(bytes32 invoiceId,address merchant,uint256 amount,uint256 dueAt,bytes32 memoHash,uint256 nonce)"
    );

    struct Quote {
        bytes32 invoiceId;
        address merchant;
        uint256 amount;
        uint256 dueAt;
        bytes32 memoHash;
        uint256 nonce;
    }

    function signQuote(Vm vm, uint256 pk, bytes32 domainSeparator, Quote memory q)
        internal
        pure
        returns (bytes memory sig)
    {
        bytes32 structHash = keccak256(
            abi.encode(QUOTE_TYPEHASH, q.invoiceId, q.merchant, q.amount, q.dueAt, q.memoHash, q.nonce)
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash)));
        return abi.encodePacked(r, s, v);
    }
}
