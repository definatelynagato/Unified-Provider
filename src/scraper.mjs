import { SITES, SOURCE_KEYS } from './lib/config.mjs';
import { HentaiScraper } from './lib/engine.mjs';

/** Create an isolated, configurable 8-source hentai scraper instance. */
export function createScraper(config = {}) {
  return new HentaiScraper(config);
}

const scraper = createScraper();

export { SITES, SOURCE_KEYS };
export default scraper;
