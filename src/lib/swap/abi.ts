// Minimal ABIs (ported from peercash-cex/abi.js).

// Komodo/GLEEC etomic-swap EtomicSwap (v1). Matches peercash-dex EtomicSwapFlat.sol.
export const ETOMIC_SWAP_ABI = [
  "function payments(bytes32) view returns (bytes20 paymentHash, uint64 lockTime, uint8 state)",
  "function ethPayment(bytes32 _id, address _receiver, bytes20 _secretHash, uint64 _lockTime) payable",
  "function erc20Payment(bytes32 _id, uint256 _amount, address _tokenAddress, address _receiver, bytes20 _secretHash, uint64 _lockTime) payable",
  "function receiverSpend(bytes32 _id, uint256 _amount, bytes32 _secret, address _tokenAddress, address _sender)",
  "function senderRefund(bytes32 _id, uint256 _amount, bytes20 _paymentHash, address _tokenAddress, address _receiver)",
  "event PaymentSent(bytes32 id)",
  "event ReceiverSpent(bytes32 id, bytes32 secret)",
  "event SenderRefunded(bytes32 id)",
];

// PaymentState enum (contract order).
export const PAYMENT_STATE = {
  Uninitialized: 0,
  PaymentSent: 1,
  ReceivedSpent: 2,
  SenderRefunded: 3,
} as const;

export const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
];
