import { runDualModeActor } from '@factory/actor-core';
import { googleNewsActorDefinition } from './actor-definition.js';

await runDualModeActor(googleNewsActorDefinition);
