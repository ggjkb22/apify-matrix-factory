import { runDualModeActor } from '@factory/actor-core';
import { youtubeChannelVideosActorDefinition } from './actor-definition.js';

await runDualModeActor(youtubeChannelVideosActorDefinition);
