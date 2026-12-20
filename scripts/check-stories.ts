// Fails when a story of the static Storybook build cannot be drawn or its play
// fails, in either theme.
// Usage: bun scripts/check-stories.ts [story-id-substring...]
import { openStories, report, storyViews } from "./stories.ts";

const views = storyViews(process.argv.slice(2));
report(views, await openStories(views));
