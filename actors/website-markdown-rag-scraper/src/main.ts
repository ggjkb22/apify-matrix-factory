import { runDualModeActor } from '@factory/actor-core';
import { websiteMarkdownRagActorDefinition } from './actor-definition.js';

await runDualModeActor(websiteMarkdownRagActorDefinition);
