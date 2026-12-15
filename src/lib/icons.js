// The icons this app names, so that no visitor's browser has to ask
// api.iconify.design for them. After using a new `lucide:` icon run
// `bun run icons`; tests/icons.test.js fails when one is missing.
import { addCollection } from '@iconify/svelte';
import icons from './icons.json';

addCollection(icons);
