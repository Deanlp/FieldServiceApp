/**
 * What Cloudflare R2 asks to keep files (https://developers.cloudflare.com/r2/pricing/, read on 26 December 2026): the first 10 GB are
 * free, and each GB more is $0.0185 a month. That is the price from 15 March 2027, and it is $0.015 until then. Reading the files costs
 * nothing that this app gets near: 10 million times a month are free.
 */
const FREE_GB = 10;
const DOLLARS_PER_GB = 0.0185;

/** Dollars a month, rounded up to a cent. */
export const storageCost = (bytes: number) => Math.ceil(Math.max(0, bytes / 1e9 - FREE_GB) * DOLLARS_PER_GB * 100) / 100;

export const sizeInWords = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} kB`);
