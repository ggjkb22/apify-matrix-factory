import { runDualModeActor } from '@factory/actor-core';
import { emailVerifierActorDefinition } from './actor-definition.js';

await runDualModeActor(emailVerifierActorDefinition);
