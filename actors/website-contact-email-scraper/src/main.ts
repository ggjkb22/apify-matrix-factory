import { runDualModeActor } from '@factory/actor-core';
import { websiteContactsActorDefinition } from './actor-definition.js';

await runDualModeActor(websiteContactsActorDefinition);
