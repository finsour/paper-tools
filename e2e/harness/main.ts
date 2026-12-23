// Puts the three packages on window, built by a bundler as a user of the packages would.
import * as jbig2 from 'jbig2-encoder';
import * as pdfslim from '@finsour/pdfslim';
import { createCompressor } from '@finsour/pdfslim/client';
import * as scanclean from 'scanclean';
import { createCleaner } from 'scanclean/client';
import { bilevelPdf, colorPdf, page } from '../inputs';
import { outputHashes, sha256 } from '../outputs';

const harness = {
  jbig2,
  scanclean,
  pdfslim,
  createCleaner,
  createCompressor,
  inputs: { bilevelPdf, colorPdf, page },
  outputHashes: () => outputHashes({ jbig2, scanclean, pdfslim }),
  sha256,
};

export type Harness = typeof harness;

declare global {
  interface Window {
    harness: Harness;
  }
}

window.harness = harness;
