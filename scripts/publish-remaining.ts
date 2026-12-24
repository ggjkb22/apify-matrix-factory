import { BATCH_2_TARGETS } from './publish-batch-2.js';
import { BATCH_3_TARGETS } from './publish-batch-3.js';
import { publishBatch } from './publish-batch.js';

await publishBatch([...BATCH_2_TARGETS, ...BATCH_3_TARGETS]).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
