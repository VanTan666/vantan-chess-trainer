# Personal practice progress
Browser-only ES module; it adds one localStorage record per existing app profile (`profileSpace + 'personalTraining.v1'`). No legacy marks are modified; guest-to-linked cloning follows the existing profile namespace. It makes no requests and is not included in the existing ID-only cloud sync. Clearing/losing browser data can remove this new local progress; export is a portable backup.

## Calling API
```js
import {createProgressStore} from './personal-progress.js';
const progress = createProgressStore(profileSpace);
const exercise = {id:'public-exercise-id',category:'tactics',theme:'fork',acceptedMoves:['e2e4']};
progress.recordAttempt(exercise, {
  attemptId: crypto.randomUUID(), // keep this ID for duplicate callbacks of the same attempt
  correct: true, hintUsed:false, solutionShown:false
});
const queue = progress.getQueue([exercise]); // exercise, record, dueDate YYYY-MM-DD, status retry/due/new
const stats = progress.getCategoryStats([exercise]); // category totals, first-attempt accuracy 0..100/null
const recommendation = progress.getRecommendation([exercise]); // category + reason code, or null
const backup = progress.exportProgress(); // version and history only, no profile identifiers or keys
progress.importProgress(JSON.stringify(backup)); // merges by stable attempt ID into current local profile
```

A completed first attempt of the local calendar day measures accuracy, not the eventual retry. Any hint or visible solution makes that attempt unsuccessful even if the answer is correct later; use one attempt ID for all callbacks representing that attempt. A true new retry needs a different ID. Incorrect attempts reset the review ladder, enter today's retry queue, and schedule tomorrow. A successful same-day retry removes the retry but does not postpone tomorrow. Due clean successes schedule 1, 3, 7 and 14 calendar days, then stay at 14. Early voluntary successes do not accelerate the schedule. No artificial completion or accuracy is inferred from old solved flags.

`getSnapshot()` returns exercises/history and `storageStatus`: `saved`, `memory` (browser unavailable/quota), or `corrupt` (original malformed stored value preserved, active session still works). Export in-memory progress before reloading. To recover corrupt storage, export current progress, explicitly clear this scope, then import the backup. `clear()` affects only this profile's training data; it does not touch old marks or sync keys.

Export files include practice timestamps, exercise IDs, categories and outcomes; treat them as personal history. They contain no app profile keys, private link identity, auth data, or full board content. Import validates version/fields/dates, omits unknown attributes, rejects conflicting attempt IDs, and merges duplicates. Simultaneous writes by two tabs are not transactionally guaranteed by browser localStorage, so avoid training in two tabs at exactly once.

Run unit tests: `node --test personal-progress.test.mjs`.
