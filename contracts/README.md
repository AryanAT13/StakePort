# StakePort contracts

`AssetFactory` deploys one `TradeableAsset` (ERC-20 shares, AMM, vesting, buyout) per listing. `MockUSDC` is the testnet payment token.

```bash
npm install
npm test                  # Hardhat test suite
npx hardhat node          # local chain
npm run deploy:local      # deploy to it and print the addresses
npm run deploy:sepolia    # needs .env, see .env.example
```
