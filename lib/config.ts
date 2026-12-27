export const CONFIG = {
  initialCoins: 10000,
  boot: 100,
  bootOptions: [10, 20, 50, 100, 200, 500],
  minBet: 100,
  maxChaal: 1600, // cap for the seen chaal amount
  potLimit: 20000,
  turnSeconds: 30,
  autoNextRoundDelayMs: 4500, // winner banner pause before the next round auto-starts
  adminGrantCap: 50000, // max coins an admin can grant in one action
  botStack: 5000, // a bot's table stack, refilled between rounds
  botNames: ["Arjun", "Priya", "Rohit", "Sneha", "Kabir", "Meera"],
};
