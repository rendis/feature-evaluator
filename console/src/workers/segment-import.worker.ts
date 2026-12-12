import {
  prepareSegmentImport,
  type ImportSource,
} from '@/components/segments/import-wizard/parse-source';

self.onmessage = ({ data }: MessageEvent<ImportSource>) => {
  // The records are JSON. Sending one string avoids cloning tens of thousands of objects.
  self.postMessage(JSON.stringify(prepareSegmentImport(data)));
};
