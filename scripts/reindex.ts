import { closeIndex, rebuildIndex } from '../src/core/searchIndex.ts';

const { count, errors } = await rebuildIndex();
console.log(`Indexed ${count} refs`);
for (const error of errors) console.log(`Skipped ${error.dir}: ${error.message}`);
closeIndex();
