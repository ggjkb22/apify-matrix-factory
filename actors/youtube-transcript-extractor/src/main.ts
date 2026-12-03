import { runDualModeActor } from '@factory/actor-core';
import { youtubeTranscriptActorDefinition } from './actor-definition.js';

await runDualModeActor(youtubeTranscriptActorDefinition);
