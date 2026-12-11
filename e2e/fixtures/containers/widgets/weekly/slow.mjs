#!/usr/bin/env node
// A long job of the test's Weekly widget: reports progress every second and a half until it is
// stopped (or its workspace restarts).
const say = (event) => console.log(JSON.stringify(event));
let round = 0;
say({ progress: 0, note: 'Starting' });
setInterval(() => {
  round += 1;
  say({ progress: Math.min(0.99, round / 100), note: `Round ${round}` });
}, 1500);
