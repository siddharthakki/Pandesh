// Community runs featured on /community/. Add a run only when:
//  - it was shared in GitHub Discussions → Show and tell with the "may feature" box ticked,
//  - the request, build and model are filled in, and
//  - it contains no personal data.
// Keep the person's own words for what went wrong. Then run: node scripts/site/build-pages.mjs --no-images
//
// {
//   author: 'github-name',              // as shown on GitHub
//   discussion: 'https://github.com/siddharthakki/Pandesh/discussions/123',
//   title: 'Sorted my downloads folder',
//   ask: 'the request as typed',
//   build: 'Build 330', model: 'gemma4:12b on Ollama', hardware: 'RTX 4070, 12 GB', time: 'about 2 minutes',
//   result: 'what happened', wrong: 'what went wrong (optional)',
// }
export const communityRuns = [];
