/**
 * What seed-sepolia.ts lists and who trades it. Data only.
 *
 * Titles and descriptions end up on IPFS and on-chain for good, so descriptions
 * say plainly that the listing is a demonstration, and every figure in them has
 * a public source or is labelled as an assumption.
 */

/** Trader index, then size: above 0 buys that % of the opening pool, below 0 sells that % of the trader's shares. */
export type Trade = readonly [trader: number, percent: number];

export type SeedAsset = {
  key: string;
  name: string;
  symbol: string;
  /** Whole USDC. */
  valuation: number;
  /** Category the AI engine should pick. Checked after the run. */
  category: string;
  issuer: 0 | 1;
  description: string;
  /** File in seed-images/, the page it came from, and the credit its licence asks for. */
  image: { file: string; source: string; credit: string };
  trades: readonly Trade[];
  /** Trader who buys the whole asset out after the trades, and who then cashes out. */
  buyout?: { buyer: number; cashOut: readonly ('issuer' | number)[] };
};

const DEMO = 'This is a demonstration listing on the Sepolia test network: no real asset is held, owned or offered, and the photo is illustrative.';

const commons = (title: string) => `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(title.replaceAll(' ', '_'))}`;
const unsplash = (id: string) => `https://unsplash.com/photos/${id}`;

export const TRADERS = [
  { displayName: 'Mara Ellison', riskProfile: 'conservative', interests: ['Real Estate', 'Art'] },
  { displayName: 'Theo Lindqvist', riskProfile: 'moderate', interests: ['Watches', 'Cars'] },
  { displayName: 'Priya Raman', riskProfile: 'moderate', interests: ['Art', 'Collectibles'] },
  { displayName: 'Kai Okafor', riskProfile: 'aggressive', interests: ['Cars', 'Watches', 'Collectibles'] },
] as const;

export const SECOND_ISSUER = { displayName: 'Ostrander Listings', riskProfile: 'moderate', interests: ['Real Estate', 'Collectibles'] } as const;

// Price shapes: climbs with dips, sideways, or an early peak that fades. No trade can
// push a price below its listing price: only shares bought from the pool can be sold
// back, and the 2% fee stays in the pool.

export const ASSETS: readonly SeedAsset[] = [
  {
    key: 'ferrari-250-gto',
    name: '1962 Ferrari 250 GTO (Chassis Series I)',
    symbol: 'GTO62',
    valuation: 45_000_000,
    category: 'VEHICLE',
    issuer: 0,
    description: `Ferrari 250 GTO with the 1962-63 Series I body and a 3.0-litre Colombo V12. 36 cars were built between 1962 and 1964. Public sales include $48.4 million (RM Sotheby's, Monterey, 2018), $51.7 million (RM Sotheby's, New York, 2023) and $38.5 million (Mecum, Kissimmee, January 2026). The valuation sits inside that range. Values depend heavily on chassis history and originality, and sales are rare. ${DEMO}`,
    image: { file: 'ferrari-250-gto.jpg', source: commons('250 GTO.jpg'), credit: 'Mike Roberts, CC BY-SA 2.0' },
    trades: [[0, 2.2], [1, 1.6], [2, 2.8], [0, -60], [3, 2.4], [1, 1.1], [2, -55], [3, 2.6], [0, 1.9]],
  },
  {
    key: 'lamborghini-veneno',
    name: '2014 Lamborghini Veneno Roadster',
    symbol: 'VENENO',
    valuation: 7_500_000,
    category: 'VEHICLE',
    issuer: 1,
    description: `Lamborghini Veneno Roadster, one of nine built on the Aventador platform with a 6.5-litre V12 and a carbon-fibre body. Reported sales are $8.3 million (Bonhams, Switzerland, 2019) and $6.0 million (SBX Cars, online, 2024). The valuation sits between them. Current dealer asking prices are higher but are not completed sales. ${DEMO}`,
    image: { file: 'lamborghini-veneno.jpg', source: commons('Lamborghini Veneno Roadster (53319026805).jpg'), credit: 'Alexandre Prevot, CC BY-SA 2.0' },
    trades: [[3, 3.1], [1, 1.4], [3, -50], [2, 2.3], [0, 1.2], [1, -65], [3, 2.7], [2, -30]],
  },
  {
    key: 'patek-5711-tiffany',
    name: 'Patek Philippe Nautilus Ref. 5711/1A-018 (Tiffany & Co. Dial)',
    symbol: 'PP5711T',
    valuation: 2_100_000,
    category: 'LUXURY_GOODS',
    issuer: 0,
    description: `Patek Philippe Nautilus reference 5711/1A-018 in steel, 40 mm, with a Tiffany Blue dial signed by both Patek Philippe and Tiffany & Co. The edition was limited to 170 pieces and released in December 2021. The photo shows the standard blue dial. The first example sold for $6.5 million at Phillips New York that month, a charity sale. Dealer asking prices in December 2026 cluster around $2 million, which is the basis for this valuation. ${DEMO}`,
    image: { file: 'patek-5711-tiffany.jpg', source: unsplash('gaBYtKLzf-I'), credit: 'Diniy Salleh, Unsplash License' },
    trades: [[1, 1.8], [2, 2.5], [1, -40], [0, 1.3], [3, 3.4], [2, -70], [1, 2.1], [3, -35], [0, 1.7], [2, 1.5]],
  },
  {
    key: 'central-park-south',
    name: 'Central Park South Trophy Penthouse (Manhattan, NY)',
    symbol: 'CPSPH',
    valuation: 20_000_000,
    category: 'REAL_ESTATE',
    issuer: 1,
    description: `Penthouse on Central Park South, Manhattan, with park views. For comparison, a penthouse at 110 Central Park South was listed at $19,995,000 in February 2026. Rental profile, as an assumption rather than a record: $70,000 a month gross, about 4.2% of the valuation a year before common charges, property tax and vacancy. Main risks are interest rates, building charges and slow resale at this price level. ${DEMO}`,
    image: { file: 'central-park-south.jpg', source: commons('Central Park Skyscrapers, December 2018.jpg'), credit: 'Fletcher, CC BY 4.0' },
    trades: [[0, 1.9], [2, 1.4], [0, -85], [3, 2.6], [2, -75], [1, 1.5], [3, -90], [0, 1.6], [1, -60]],
  },
  {
    key: 'star-island',
    name: 'Star Island Waterfront Mansion (Miami Beach, FL)',
    symbol: 'STARIS',
    valuation: 52_000_000,
    category: 'REAL_ESTATE',
    issuer: 0,
    description: `Waterfront house on Star Island, a private residential island in Biscayne Bay, Miami Beach. Recent sales on the island include $120 million for a 2.5-acre estate (March 2025) and $55 million for 1 Star Island Drive (July 2026). The valuation is set just below the more recent sale. Main risks are flood and wind insurance costs, and a small pool of buyers. ${DEMO}`,
    image: { file: 'star-island.jpg', source: commons('Miami3.JPG'), credit: 'Mspasojevic, CC BY-SA 4.0' },
    trades: [[2, 2.4], [2, -80], [0, 1.7], [1, 2.2], [0, -70], [3, 1.9], [1, -85], [3, -50]],
  },
  {
    key: 'pamp-gold-bar',
    name: '100 oz PAMP Gold Bar',
    symbol: 'PAMP100',
    valuation: 354_500,
    category: 'COMMODITY',
    issuer: 1,
    description: `100 troy ounce gold bar. PAMP is a Swiss refiner on the London Bullion Market Association's Good Delivery List. The valuation is 100 ounces at about $3,545 per ounce, the spot price on 30 December 2026, with no premium added. The price moves with spot gold and pays no income; storage and insurance are ongoing costs. ${DEMO}`,
    image: { file: 'pamp-gold-bar.jpg', source: commons('Gold bullion 1.jpg'), credit: 'Szaaman, public domain' },
    trades: [[0, 1.2], [1, 1.5], [0, 0.9], [2, 1.8], [1, -45], [0, 1.4], [3, 1.6], [2, -35]],
  },
  {
    key: 'banksy-love-is-in-the-air',
    name: 'Banksy — Love Is in the Air',
    symbol: 'BANKSY',
    valuation: 10_500_000,
    category: 'ART',
    issuer: 0,
    description: `"Love Is in the Air" is Banksy's stencil image of a masked protester throwing a bouquet, first painted in the West Bank in the early 2000s and later made as a small edition of canvases. Two canvases sold at Sotheby's New York in 2021, for $12.9 million in May and $8.1 million in November. The valuation is the midpoint. Contemporary art prices swing widely, and authenticity rests on the artist's own certification body, Pest Control. The photo shows a different Banksy work, a mural in the West Bank. ${DEMO}`,
    image: { file: 'banksy-love-is-in-the-air.jpg', source: unsplash('QYfFCOFqf7o'), credit: 'Dan Meyers, Unsplash License' },
    trades: [[3, 3.6], [1, 1.8], [3, -90], [2, 3.2], [1, -70], [0, 1.4], [2, -85], [3, 2.2]],
  },
  {
    key: 'battery-patents',
    name: 'Solid-State Battery Electrolyte US Utility Patent Portfolio',
    symbol: 'SSBIP',
    valuation: 4_150_000,
    category: 'INTELLECTUAL_PROPERTY',
    issuer: 1,
    description: `Illustrative portfolio of 24 US utility patents covering solid electrolytes for lithium batteries. The valuation uses $173,000 per issued US patent, the average asking price reported for the brokered patent market in 2022. A US utility patent lasts 20 years from filing. Main risks are invalidation, competing chemistries, and patents that never earn licence income. ${DEMO}`,
    image: { file: 'battery-patents.jpg', source: commons('Prototype battery testing (5113771331).jpg'), credit: 'Oak Ridge National Laboratory, CC BY 2.0' },
    trades: [[3, 3.8], [1, 2.6], [2, 2.1], [3, -65], [1, -80], [2, -70], [3, -85], [0, 0.6]],
  },
  {
    key: 'spacex-equity',
    name: 'SpaceX Class A Equity Tranche (SPCX, Held via SPV)',
    symbol: 'SPCXSPV',
    valuation: 15_100_000,
    category: 'EQUITY',
    issuer: 0,
    description: `Exposure to 100,000 Class A shares of Space Exploration Technologies Corp., held through a special purpose vehicle. SpaceX listed on Nasdaq as SPCX on 12 June 2026 at $135 a share, so this is no longer a pre-IPO position. The valuation uses the $151.00 close of 30 December 2026. It is a single-company holding with no diversification, and an SPV adds fees and a layer between holders and the shares. ${DEMO}`,
    image: { file: 'spacex-equity.jpg', source: commons('First Launch of SpaceX Falcon Heavy.jpg'), credit: 'Daniel Oberhaus, CC BY 4.0' },
    trades: [[3, 2.9], [1, 1.3], [3, -45], [0, 1.6], [2, 2.4], [3, 2.1], [1, -80], [2, -40], [0, 2.3]],
  },
  {
    key: 'streaming-royalty',
    name: 'Multi-Platinum 2000s Streaming Master Royalty Contract',
    symbol: 'ROYAL2K',
    valuation: 4_800_000,
    category: 'REVENUE_CONTRACT',
    issuer: 1,
    description: `Illustrative contract paying a share of master-recording income from a 2000s pop catalogue, mostly streaming. The valuation assumes $400,000 a year of net label income at a 12x multiple, the low end of the 12x to 18x reported for catalogue sales in 2026. Income normally declines as recordings age, and it depends on streaming rates and accurate label accounting. ${DEMO}`,
    image: { file: 'streaming-royalty.jpg', source: commons('Recording studio console for DAW work (2016-03-23 15.01.29 by DayronV @pixabay 1290087).jpg'), credit: 'Dayron Villaverde, CC0' },
    trades: [[1, 2.9], [3, 3.5], [0, 1.2], [1, -75], [3, -80], [0, -60], [2, 0.7]],
  },
  {
    key: 'mayfair-title-deed',
    name: 'Mayfair Freehold Townhouse Ownership Title Deed (London W1)',
    symbol: 'MAYFAIR',
    valuation: 14_070_000,
    category: 'DEED',
    issuer: 0,
    description: `Freehold title to a townhouse in Mayfair, London W1. A refurbished house on Chesterfield Hill sold for £10.995 million in 2026, about $14.07 million at $1.28 to the pound, which is the basis for this valuation. A house on Culross Street sold for £20 million. In England, ownership is proved by the Land Registry entry rather than a paper deed. Main risks are currency moves, stamp duty and listed-building limits. ${DEMO}`,
    image: { file: 'mayfair-title-deed.jpg', source: commons('24 Berkeley Square, Mayfair, November 2022.jpg'), credit: 'No Swan So Fine, CC BY-SA 4.0' },
    trades: [[1, 1.6], [0, 2.1], [1, -90], [2, 1.3], [0, -75], [3, 2.5], [2, -80]],
  },
  {
    key: 'amazon-carbon',
    name: 'Verra VCS Amazon Rainforest Preservation Block (10,000 tCO2e)',
    symbol: 'VCSAMZ',
    valuation: 115_000,
    category: 'CARBON_ENERGY',
    issuer: 1,
    description: `Block of 10,000 carbon credits, each for one tonne of CO2 equivalent, from forest protection in the Brazilian Amazon under Verra's Verified Carbon Standard. Fastmarkets reported $9 to $14 a tonne for one such project's 2023 credits in April 2026; the valuation uses $11.50. Main risks are project quality reviews, fire and logging that reverse the savings, and a thin market. ${DEMO}`,
    image: { file: 'amazon-carbon.jpg', source: commons('Amazon CIAT (3).jpg'), credit: 'Neil Palmer/CIAT, CC BY-SA 2.0' },
    trades: [[2, 2.7], [3, 2.2], [2, -85], [1, 1.6], [3, -90], [0, 1.1], [1, -70], [2, 1.9], [0, -80]],
  },
  {
    key: 'rolex-daytona',
    name: 'Rolex Cosmograph Daytona Ref. 116500LN (Black Dial)',
    symbol: 'RLX116500',
    valuation: 27_000,
    category: 'LUXURY_GOODS',
    issuer: 1,
    description: `Rolex Cosmograph Daytona reference 116500LN in steel, 40 mm, with a black dial, a black ceramic bezel and the automatic calibre 4130. It was made from 2016 to 2023. WatchCharts put the reference's market price at $27,930 in December 2026, and black dials usually sell for a little less than white ones. Prices have fallen from their 2022 peak. ${DEMO}`,
    image: { file: 'rolex-daytona.jpg', source: unsplash('M0ZTefCqako'), credit: 'Tran Phuc, Unsplash License' },
    trades: [[2, 1.8], [0, 1.5], [3, 2.4], [2, -40], [1, 1.9], [0, 1.2]],
    // Trader 1 keeps unclaimed shares, so the site also shows a payout still waiting.
    buyout: { buyer: 3, cashOut: ['issuer', 0, 2] },
  },
];
