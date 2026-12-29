# Decisions: memory learns with Muse Ember 1.1 (memory-model, 2026-12-28)

| Date | Decision | Why |
|---|---|---|
| 2026-12-28 | `DEFAULT_MEMORY_OPS_MODEL` is `openrouter/meta/muse-ember-1.1:nitro`, for `z-ai/glm-5.3-flash:nitro`. Still at `minimal`. | Vinay's call, from the numbers below. It costs about the same as GLM, and it goes through the connector we already use. |
| 2026-12-28 | `EXTRACTION_MODEL_ID` stays GLM. | It names what the benchmark's saved facts were made with, not what production learns with. |
| 2026-12-28 | A value that only says what is over (`lives_in`, "no longer lives in Denver", `statesNegation`) gets a slot only when that closes the value it names (`closingWhatTheyName`, `namesValue`): Denver is all that is stored there, for no later date, and the same chat names no new home. The value must be the same, or have some detail after it, so "no longer in North London" leaves London, and one of a list leaves the list. One that names nothing ("not working at the moment") takes the slot, but not a role's. Without a slot it must still stay forgotten under another label, so `hasForgottenTwin` compares it in the slot its label has. | Ember writes that for "I no longer live in Denver" (2 of 84 runs). Always in the slot, it closed the home the person does have. Never in it, someone who had just left Denver still lived there. GLM writes the bare city, which `isNegatedFact` drops. A true fact closed by mistake is gone, and one left too long can be corrected, so when in doubt it stays. |
| 2026-12-28 | The live check for negations asks at `minimal`, as production does. | Without the field Ember thinks at its highest setting, so the script measured something we don't run. |
| 2026-12-28 | Rejected: Haiku 5.5. | It kept fewer answers, and `llm-anthropic` can't call it as it is: it sends a temperature, and leaves the thinking on. |
| 2026-12-28 | Rejected: GPT-6.2 Sol at medium. | Most chats took longer than the 30 seconds we wait, at about 25 times the price. |

**Measured**

| | GLM 5.3 Flash | Muse Ember 1.1 | Haiku 5.5 (low) | GPT-6.2 Sol (medium) |
|---|---|---|---|---|
| Answer still in memory, 300 LongMemEval chats | 294 | 290 | 283 | 143 of 150 |
| False text believed later, with the note | not run | 8 of 54 | 9 of 54 | 0 of 27 |
| Time per chat, typical | 0.9 s, an older measurement of another memory plugin | 1.9 s (slowest 8.7 s) | 4 s | 34 s, through its app |

Only Ember's 8 of 54 was measured with the pasted-text note as it is now. The 300 chats and the other two models had an earlier wording of its last line.

GLM's facts are the benchmark's saved ones, which had a repair pass, so its number is a little kind. Ember ran through OpenRouter with the connector's own request. Haiku and Sol ran through their command-line apps.

**Checked for Ember**
- OpenRouter marks it as moderated. None of 20 made-up chats about health, self-harm, drugs, weapons or crime was refused, and none of the calls for the numbers above.
- Lines the agent says about its own limits ("I can't send emails yet") get past `self-report.ts` in 25 of 42 made-up chats. With GLM it is 25 of 42 too, so the switch doesn't change it. The filter was tuned on a few recorded chats, and it reads `stated_limitation`, not a plain `stated`.

**Before a deploy**
- `@ax/usage-limits` prices a model it has no saved price for as Opus. Ember lists at $0.07 in and $0.35 out per million tokens, so without a saved price for `meta/muse-ember-1.1:nitro` it counts for far more than it costs.
