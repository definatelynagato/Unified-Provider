import { detectSiteKey } from '../http.mjs';
import { createM8Adapter } from './m8.mjs';
import { createM7Adapter } from './m7.mjs';
import { createM3Adapter } from './m3.mjs';
import { createM5Adapter } from './m5.mjs';
import { createM2Adapter } from './m2.mjs';
import { createM4Adapter } from './m4.mjs';
import { createM6Adapter } from './m6.mjs';
import { createM1Adapter } from './m1.mjs';
import { createM9Adapter } from './m9.mjs';
import { createM10Adapter } from './m10.mjs';
import { createM11Adapter } from './m11.mjs';
import { createM12Adapter } from './m12.mjs';
import { createM13Adapter } from './m13.mjs';

export function createAdapters(http) {
  const list = [
    createM1Adapter(http),
    createM2Adapter(http),
    createM3Adapter(http),
    createM4Adapter(http),
    createM5Adapter(http),
    createM6Adapter(http),
    createM7Adapter(http),
    createM8Adapter(http),
    createM9Adapter(http),
    createM10Adapter(http),
    createM11Adapter(http),
    createM12Adapter(http),
    createM13Adapter(http)
  ];
  const byKey = Object.fromEntries(list.map((a) => [a.key, a]));
  return {
    list,
    byKey,
    resolveKey: (urlOrKey) => (byKey[urlOrKey] ? urlOrKey : detectSiteKey(urlOrKey))
  };
}
