import { runDualModeActor } from '@factory/actor-core';
import { youtubeSearchCommentsActorDefinition } from './actor-definition.js';

await runDualModeActor(youtubeSearchCommentsActorDefinition);
