import { runDualModeActor } from '@factory/actor-core';
import { shopifyProductsActorDefinition } from './actor-definition.js';

await runDualModeActor(shopifyProductsActorDefinition);
