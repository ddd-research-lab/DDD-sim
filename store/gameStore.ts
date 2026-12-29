import { create } from 'zustand';
import { GameState, Card, ZoneType } from '@/types';
import { decompressHistory, isCompressedHistory } from '@/lib/historyCompression';
import { formatLog, getCardName } from '@/data/locales';
import { CARD_DATABASE } from '@/data/cards';

// Extend GameState locally if needed or just use it. 
// Since GameState is imported, we should update types.ts.
// But we can cast or extend here for the store.
// Let's check where GameState is defined. It is imported from '@/types'.
// I should update '@/types'.

// Ark Crisis Material Validation Helper
const checkArkCrisisMaterials = (mats: Card[]): boolean => {
    if (mats.length !== 4) return false;

    const hasFusion = mats.some(m => m.subType?.includes('FUSION'));
    const hasSynchro = mats.some(m => m.subType?.includes('SYNCHRO'));

    // Special Rule: Deus Machinex (c018) can be Xyz OR Pendulum
    const machinexes = mats.filter(m => m.cardId === 'c018');
    const others = mats.filter(m => m.cardId !== 'c018');

    const checkCombinations = (remainingMats: Card[], foundXyz: boolean, foundPend: boolean): boolean => {
        if (remainingMats.length === 0) return foundXyz && foundPend;
        const [current, ...rest] = remainingMats;

        const possible: boolean[] = [];
        const isX = current.subType?.includes('XYZ');
        const isP = current.subType?.includes('PENDULUM');

        if (current.cardId === 'c018') {
            // Can be Xyz or Pend (Special handling for Deus Machinex)
            // But wait, the requirements are: 1 Fusion, 1 Synchro, 1 Xyz, 1 Pend.
            // If we have 2 Machinexes, one can be Xyz, one can be Pend.
            // If we have 1 Machinex, it can be either.
            if (!foundXyz) possible.push(checkCombinations(rest, true, foundPend));
            if (!foundPend) possible.push(checkCombinations(rest, foundXyz, true));
        } else {
            const nowX = foundXyz || isX;
            const nowP = foundPend || isP;
            // Must be at least one of them to be useful (and not already found or we don't care about duplicates?)
            // Actually, we need EXACTLY one of each type in the 4-set.
            // Wait, the user said "計4体". 
            // So among the 4:
            // - Fusion must exist
            // - Synchro must exist
            // - Xyz must exist
            // - Pendulum must exist
            // Machinex can substitute X OR P.

            // If this 'current' card is Fusion or Synchro, we skip (already checked mats.some for those)
            // No, we need to make sure 1 card maps to 1 requirement.
            return checkCombinations(rest, nowX || false, nowP || false);
        }
        return possible.some(p => p);
    };

    // Refined logic:
    // We need 4 cards that can collectively cover {Fusion, Synchro, Xyz, Pendulum}.
    // Each card can be one or more types. Machinex is {Xyz, Pendulum} PLUS the special rule makes it {Xyz, Pendulum} again.
    // Let's use a simpler check:
    // Can we assign each card to a unique requirement?
    const requirements = ['FUSION', 'SYNCHRO', 'XYZ', 'PENDULUM'];
    const canSatisfy = (card: Card, req: string): boolean => {
        if (req === 'FUSION') return card.subType?.includes('FUSION') || false;
        if (req === 'SYNCHRO') return card.subType?.includes('SYNCHRO') || false;
        if (req === 'XYZ') return card.subType?.includes('XYZ') || card.cardId === 'c018';
        if (req === 'PENDULUM') return card.subType?.includes('PENDULUM') || card.cardId === 'c018';
        return false;
    };

    const solve = (cardIdx: number, usedReqs: Set<string>): boolean => {
        if (usedReqs.size === 4) return true;
        if (cardIdx >= mats.length) return false;
        for (const req of requirements) {
            if (!usedReqs.has(req) && canSatisfy(mats[cardIdx], req)) {
                usedReqs.add(req);
                if (solve(cardIdx + 1, usedReqs)) return true;
                usedReqs.delete(req);
            }
        }
        return false;
    };

    return solve(0, new Set<string>());
};

// --- Extra Deck Sorting Helper ---
const sortExtraDeck = (instanceIds: string[], cards: { [id: string]: Card }): string[] => {
    const getCategory = (card: Card): number => {
        const subType = (card.subType || '').toUpperCase();
        if (subType.includes('FUSION')) return 0;
        if (subType.includes('SYNCHRO')) return 1;
        if (subType.includes('XYZ')) return 2;
        if (subType.includes('LINK')) return 3;
        return 4; // Others (e.g., Main Deck Pendulums in EX)
    };

    return [...instanceIds].sort((a, b) => {
        const cardA = cards[a];
        const cardB = cards[b];
        if (!cardA || !cardB) return 0;

        const catA = getCategory(cardA);
        const catB = getCategory(cardB);

        if (catA !== catB) return catA - catB;

        // Internal Sort
        if (catA <= 2) { // Fusion, Synchro, Xyz
            const valA = cardA.level || cardA.rank || 0;
            const valB = cardB.level || cardB.rank || 0;
            if (valA !== valB) return valA - valB;

            const fuA = cardA.faceUp ? 1 : 0;
            const fuB = cardB.faceUp ? 1 : 0;
            if (fuA !== fuB) return fuA - fuB;
        }

        if (catA === 3) { // Link
            // Gilgamesh (c017) -> Zeus Ragnarok (c028) -> Beyond (c038) -> Deathcaster (c046) -> Gravity Controller (c047)
            const order: { [key: string]: number } = { 'c017': 0, 'c028': 1, 'c038': 2, 'c046': 3, 'c047': 4 };
            const ordA = order[cardA.cardId] ?? 99;
            const ordB = order[cardB.cardId] ?? 99;
            return ordA - ordB;
        }

        return 0; // Maintain order for others
    });
};

// Archetype identification helper
export const isDDArchetype = (card: any): boolean => {
    if (!card) return false;
    const n = (card.name || '').toUpperCase();
    const nj = (card.nameJa || '');
    return n.includes('DD') || n.includes('DARK CONTRACT') || nj.includes('DD') || nj.includes('契約書');
};

export const isCardNegated = (state: any, cardId: string): boolean => {
    const card = state.cards[cardId];
    if (!card) return false;

    // 1. Check individual negation modifiers
    if (state.cardPropertyModifiers[cardId]?.isNegated) {
        return true;
    }

    // 2. Check field-wide negation by Kali Yuga (c044)
    const kaliYugaInstance = [...state.monsterZones, ...state.extraMonsterZones].find(id => {
        if (!id) return false;
        return state.cards[id]?.cardId === 'c044';
    });

    if (kaliYugaInstance) {
        const isKaliYugaNegated = state.cardPropertyModifiers[kaliYugaInstance]?.isNegated;
        if (!isKaliYugaNegated) {
            const isFieldCard = state.monsterZones.includes(cardId) ||
                                state.extraMonsterZones.includes(cardId) ||
                                state.spellTrapZones.includes(cardId) ||
                                state.fieldZone === cardId;
            if (isFieldCard && cardId !== kaliYugaInstance) {
                return true;
            }
        }
    }

    return false;
};

export const isZoneLinkedByMonster = (state: any, mmzIdx: number): boolean => {
    const occupiedEMZ = state.extraMonsterZones
        .map((id: string | null, i: number) => ({ id, index: i, type: 'EXTRA_MONSTER_ZONE' }))
        .filter((x: any) => x.id !== null);

    const occupiedMMZ = state.monsterZones
        .map((id: string | null, i: number) => ({ id, index: i, type: 'MONSTER_ZONE' }))
        .filter((x: any) => x.id !== null);

    const linkMonsters = [...occupiedEMZ, ...occupiedMMZ].filter(x => state.cards[x.id!].subType?.includes('LINK'));

    return linkMonsters.some(l => {
        const card = state.cards[l.id!];
        const markers: string[] = card.linkMarkers || [];
        const originType = l.type;
        const originIdx = l.index;

        return markers.some(m => {
            let targetMMZ = -1;
            if (originType === 'EXTRA_MONSTER_ZONE') {
                if (originIdx === 0) { // Left EMZ
                    if (m === 'BOTTOM_LEFT') targetMMZ = 0;
                    if (m === 'BOTTOM') targetMMZ = 1;
                    if (m === 'BOTTOM_RIGHT') targetMMZ = 2;
                } else if (originIdx === 1) { // Right EMZ
                    if (m === 'BOTTOM_LEFT') targetMMZ = 2;
                    if (m === 'BOTTOM') targetMMZ = 3;
                    if (m === 'BOTTOM_RIGHT') targetMMZ = 4;
                }
            } else if (originType === 'MONSTER_ZONE') {
                if (m === 'LEFT' && originIdx > 0) targetMMZ = originIdx - 1;
                if (m === 'RIGHT' && originIdx < 4) targetMMZ = originIdx + 1;
            }
            return targetMMZ === mmzIdx;
        });
    });
};

// Strict DD Card identification (includes c034 which is treated as a DD card)
const isStrictlyDDCard = (card: any): boolean => {
    if (!card) return false;
    if (card.cardId === 'c034') return true;
    const n = (card.name || '').toUpperCase();
    const nj = (card.nameJa || '');
    return n.includes('DD') && !n.includes('DARK CONTRACT') && !nj.includes('契約書');
};

// Define card logics (Trigger Effects / Quick Effects when conditions are met)
export const EFFECT_LOGIC: { [cardId: string]: (store: any, selfId: string, fromLocation?: string, summonVariant?: string, isUsedAsMaterial?: boolean) => void } = {

    // One for One logic
    'c036': (store, selfId, fromLocation) => {
        if (store.spellTrapZones.includes(selfId) && fromLocation === 'HAND') {
            useGameStore.getState().pushHistory(true);
            store.startEffectSelection(
                store.language === 'ja' ? '「ワン・フォー・ワン」の効果を発動しますか？' : 'Activate "One for One"?',
                [{ label: store.language === 'ja' ? 'はい' : 'Yes', value: 'yes' }, { label: store.language === 'ja' ? 'いいえ' : 'No', value: 'no' }],
                (choice: string, isNegated?: boolean) => {
                    const c036Name = getCardName(store.cards[selfId], store.language);

                    if (choice === 'yes') {
                        store.startSearch(
                            // 1. Discard Cost
                            (c: any) => c.type === 'MONSTER',
                            (discardId: string) => {
                                const costCardName = getCardName(useGameStore.getState().cards[discardId], store.language);
                                useGameStore.getState().moveCard(discardId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true); // skip log

                                // Retrospectively remove the 'Place' and 'Ash' logs to unify them
                                useGameStore.setState(s => {
                                    const ashLog = formatLog('log_ash_blossom_negated');
                                    return {
                                        logs: s.logs.filter(l => !(l.includes(c036Name) && l.includes('置く')) && l !== ashLog)
                                    };
                                });

                                if (isNegated) {
                                    // Negated by Ash Blossom: Cost is paid, but effect does not resolve. Send to GY.
                                    useGameStore.getState().moveCard(selfId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);
                                    useGameStore.getState().addLog(formatLog('log_one_for_one_negated', { cost: costCardName }));
                                    return;
                                }

                                // 2. Special Summon from Deck
                                const currentState = useGameStore.getState();
                                currentState.startSearch(
                                    (c: any) => c.level === 1 && c.type === 'MONSTER',
                                    (summonId: string) => {
                                        const s2 = useGameStore.getState();
                                        const emptyIndices = s2.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                        if (emptyIndices.length > 0) {
                                            s2.startZoneSelection(
                                                store.language === 'ja' ? '特殊召喚するゾーンを選択してください。' : 'Select a zone to Special Summon.',
                                                (t: string, zi: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(zi),
                                                (t: string, zi: number) => {
                                                    const finalState = useGameStore.getState();
                                                    const summonCardName = getCardName(finalState.cards[summonId], store.language);
                                                    finalState.moveCard(summonId, 'MONSTER_ZONE', zi, 'DECK', false, true, undefined, true);
                                                    finalState.moveCard(selfId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);
                                                    finalState.addLog(formatLog('log_one_for_one_success', { card: summonCardName, cost: costCardName }));
                                                    finalState.pushHistory(true);
                                                }
                                            );
                                        } else {
                                            s2.moveCard(selfId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);
                                            s2.addLog(formatLog('log_one_for_one_success', { card: '（失敗）', cost: costCardName }));
                                        }
                                    },
                                    store.language === 'ja' ? '特殊召喚するレベル１モンスターを選択' : 'Select Level 1 Monster to Special Summon',
                                    currentState.deck
                                );
                            },
                            store.language === 'ja' ? '墓地へ送るモンスターを選択' : 'Select a monster to send to GY',
                            store.hand
                        );
                    } else {
                        // Cancel activation, return to hand. Remove the 'Place' log to keep history clean.
                        useGameStore.setState(s => {
                            return { logs: s.logs.filter(l => !(l.includes(c036Name) && l.includes('置く'))) };
                        });
                        useGameStore.getState().moveCard(selfId, 'HAND', undefined, undefined, false, false, undefined, true);
                    }
                },
                true, // canAshBlossom
                selfId
            );
        }
    },
    'c038': (store, selfId, fromLocation) => {
        // Ensure Beyond is face-up on the field (Link Summon / Special Summon success)
        const isOnField = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);
        if (!isOnField) return;

        // HOPT for search effect upon Link Summon
        if (store.turnEffectUsage['c038']) return;

        store.startEffectSelection(
            store.language === 'ja'
                ? '「軌跡の魔術師」のリンク召喚成功時の効果を発動しますか？（デッキからPモンスターをサーチ）'
                : 'Activate the effect of "Beyond the Pendulum" upon Link Summon? (Search a Pendulum Monster)',
            [{ label: store.language === 'ja' ? 'はい' : 'Yes', value: 'yes' }, { label: store.language === 'ja' ? 'いいえ' : 'No', value: 'no' }],
            (choice: string, isNegated?: boolean) => {
                if (choice === 'yes') {
                    store.addTurnEffectUsage('c038');
                    if (isNegated) return;

                    store.startSearch(
                        (c: any) => c.subType?.includes('PENDULUM'),
                        (selectedId: string) => {
                            const s2 = useGameStore.getState();
                            const cardName = getCardName(s2.cards[selectedId], s2.language);
                            s2.moveCard(selectedId, 'HAND', undefined, undefined, false, false, undefined, true);
                            s2.addLog(s2.language === 'ja'
                                ? `${cardName}をサーチ（ビヨンド効果）`
                                : `Search [${cardName}] (Beyond effect)`);

                            // Lock active
                            useGameStore.setState({ beyondLockActive: true });
                        },
                        store.language === 'ja' ? '手札に加えるペンデュラムモンスターを選択してください' : 'Select a Pendulum Monster to add to hand',
                        store.deck
                    );
                } else {
                    const sNo = useGameStore.getState();
                    sNo.addLog(sNo.language === 'ja'
                        ? '軌跡の魔術師の効果を発動しませんでした。'
                        : 'Did not activate the effect of Beyond the Pendulum.');
                }
            },
            true, // canAshBlossom (Negatable by Ash Blossom!)
            selfId
        );
    },

    'c004': (store, selfId, fromLocation) => {
        // [Monster Effect] If Summoned: Choice between Add Contract or Return DD
        if ((store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId)) && fromLocation) {
            // HOPT: Always read from the freshest Zustand state to catch negations applied via Ash Blossom
            if (useGameStore.getState().turnEffectUsage['c004']) {
                store.addLog(formatLog('log_hopt_used', { card: getCardName(store.cards[selfId], store.language) }));
                return;
            }

            const options = [{ label: formatLog('label_contract_search_deck'), value: 'search' }];

            const hasDDToReturn = [...store.monsterZones, ...store.extraMonsterZones, ...store.spellTrapZones].some(id =>
                id && id !== selfId && isDDArchetype(store.cards[id])
            );
            if (hasDDToReturn) {
                options.push({ label: formatLog('label_dd_return_field'), value: 'return' });
            }
            options.push({ label: formatLog('ui_cancel'), value: 'cancel' });

            store.startEffectSelection(
                formatLog('prompt_kepler_select_effect'),
                options,
                (choice: string, isNegated: boolean) => {
                    if (choice === 'cancel') {
                        return;
                    } else if (choice === 'search') {
                        // Droll & Lock Bird check for search effect
                        if (useGameStore.getState().drollActive) {
                            store.addLog(formatLog('log_droll_blocked'));
                            useGameStore.getState().addTurnEffectUsage('c004');
                            return;
                        }
                        useGameStore.getState().addTurnEffectUsage('c004'); // Use getState() to ensure freshest reference
                        if (isNegated) return;
                        store.startSearch(
                            (c: any) => c.name.includes('Dark Contract') || c.name.includes('契約書'),
                            (selectedId: string) => {
                                const cardName = getCardName(useGameStore.getState().cards[selectedId], store.language);
                                store.moveCard(selectedId, 'HAND', undefined, undefined, false, false, undefined, true);
                                store.addLog(formatLog('log_kepler_added_hand', { card: cardName }));
                                useGameStore.getState().pushHistory(true);
                            },
                            formatLog('prompt_contract_search'),
                            store.deck
                        );
                    } else if (choice === 'return') {
                        useGameStore.getState().addTurnEffectUsage('c004'); // Use getState() to ensure freshest reference
                        if (isNegated) return;
                        store.startTargeting(
                            (card: any) => {
                                const onField = store.monsterZones.includes(card.id) || store.extraMonsterZones.includes(card.id) || store.spellTrapZones.includes(card.id);
                                return onField && card.id !== selfId && isDDArchetype(card);
                            },
                            (targetId: string) => {
                                const cardName = getCardName(useGameStore.getState().cards[targetId], store.language);
                                store.moveCard(targetId, 'HAND', undefined, undefined, false, false, undefined, true);
                                store.addLog(formatLog('log_kepler_returned_hand', { card: cardName }));
                                useGameStore.getState().pushHistory(true);
                            }
                        );
                    }
                }, true, selfId
            );

        }
    },
    // DDD Flame King Genghis (c007) and High King Genghis (c019)
    // [Effect] If another "DD" is SS: Target 1 "DD" in GY; SS it.
    'c007': (store, selfId, fromLocation) => {
        if (!store.monsterZones.includes(selfId) && !store.extraMonsterZones.includes(selfId)) return;
        // Fix: Strictly require TRIGGER. preventing manual activation.
        if (fromLocation !== 'TRIGGER') return;

        const cardName = store.cards[selfId].name;
        const usageKey = `${cardName}_opt`; // HOPT per name
        if (store.turnEffectUsage[usageKey]) {
            if (fromLocation !== 'TRIGGER') store.addLog(store.language === 'ja' ? formatLog('log_error_condition') : `"${cardName}" effect already used this turn.`);
            // Automatically clear from triggers if already used
            useGameStore.setState(prev => ({ triggerCandidates: prev.triggerCandidates.filter(id => id !== selfId) }));
            return;
        }

        const hasTarget = store.graveyard.some((id: string) => isDDArchetype(store.cards[id]) && store.cards[id].type === 'MONSTER');
        if (!hasTarget) {
            if (fromLocation !== 'TRIGGER') store.addLog(store.language === 'ja' ? formatLog('log_search_fail') : 'No valid "DD" monsters in GY.');
            useGameStore.setState((prev: any) => ({ triggerCandidates: prev.triggerCandidates.filter((id: string) => id !== selfId) }));
            return;
        }

        store.startEffectSelection(formatLog('prompt_genghis_gy_ss', { card: getCardName(store.cards[selfId], store.language) }), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
            // Remove from triggers as soon as choice is picked
            const usageKey = `${cardName}_opt`;
            useGameStore.setState(prev => ({ triggerCandidates: prev.triggerCandidates.filter(id => id !== selfId) }));

            if (choice === 'yes') {
                if (isNegated) {
                    store.addTurnEffectUsage(usageKey, selfId);
                    return;
                }
                store.addTurnEffectUsage(usageKey, selfId); // Mark as used even before selection to prevent re-trigger during search if moveCard called
                store.startSearch(
                    (c: any) => store.graveyard.includes(c.id) && isDDArchetype(c) && c.type === 'MONSTER',
                    (tid: string) => {
                        const emptyIndices = store.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                        if (emptyIndices.length > 0) {
                            store.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                                const ssCardName = getCardName(store.cards[tid], store.language);
                                const sourceCardName = getCardName(store.cards[selfId], store.language);
                                useGameStore.getState().moveCard(tid, 'MONSTER_ZONE', i, 'GRAVEYARD', false, true, undefined, true);
                                store.addLog(formatLog('log_genghis_ss', { card: ssCardName, source: sourceCardName }));
                                store.addTurnEffectUsage(usageKey, selfId);
                                useGameStore.getState().pushHistory(true);
                            });
                        }
                    },
                    formatLog('prompt_select_dd_ss'),
                    store.graveyard
                );
            }
        }, false, selfId);
    },
    'c019': (store, selfId, fromLocation) => {
        // High King Genghis shares the same SS trigger logic as Flame King Genghis
        // (Also has a negation effect, but focusing on SS per user request)
        EFFECT_LOGIC['c007'](store, selfId, fromLocation);
    },
    'c041': (store, selfId, fromLocation) => {
        // Executive Alexander shares the same SS trigger logic as Genghis
        EFFECT_LOGIC['c007'](store, selfId, fromLocation);
    },
    'c044': (store, selfId, fromLocation) => {
        // [Xyz Effect] Detach 1; Set 1 "Dark Contract" from GY (Turn 1)
        if (store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId)) {
            if (fromLocation) return; // Ignition only

            const usage = store.turnEffectUsage['c044_effect'] || 0;
            if (usage >= 1) {
                store.addLog(formatLog('log_effect_already_used', { card: getCardName(store.cards[selfId], store.language) }));
                return;
            }

            const hasMaterials = store.materials[selfId] && store.materials[selfId].length > 0;
            const contractsInGY = store.graveyard.filter((id: string) => {
                const c = store.cards[id];
                if (!c) return false;
                const nameEng = (c.name || '').toUpperCase();
                const nameJa = c.nameJa || '';
                return isDDArchetype(c) && (nameEng.includes('CONTRACT') || nameJa.includes('契約書'));
            });
            const emptySTZoneIndices = store.spellTrapZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);

            if (hasMaterials && contractsInGY.length > 0 && emptySTZoneIndices.length > 0) {
                store.startEffectSelection(
                    formatLog('prompt_c044_activate'),
                    [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                    (choice: string, isNegated?: boolean) => {
                        if (choice === 'yes') {
                            const materials = store.materials[selfId];
                            store.startEffectSelection(
                                store.language === 'ja' ? '取り除く素材を選択してください：' : 'Select material to detach:',
                                materials.map((mid: string) => ({ label: getCardName(store.cards[mid], store.language), value: mid })),
                                (matId: string) => {
                                    useGameStore.setState({ isBatching: true });
                                    store.moveCard(matId, 'GRAVEYARD', 0, 'MATERIAL', false, false, undefined, true);
                                    store.addTurnEffectUsage('c044_effect');

                                    if (isNegated) {
                                        useGameStore.setState({ isBatching: false });
                                        useGameStore.getState().pushHistory(true);
                                        useGameStore.getState().processUiQueue();
                                        return;
                                    }

                                        // Check empty zones again dynamically
                                        const s = useGameStore.getState();
                                        const freshEmpty = s.spellTrapZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                        if (freshEmpty.length === 0) {
                                            useGameStore.setState({ isBatching: false });
                                            useGameStore.getState().pushHistory(true);
                                            useGameStore.getState().processUiQueue();
                                            return;
                                        }

                                        const freshGY = s.graveyard.filter((id: string) => {
                                            const c = s.cards[id];
                                            if (!c) return false;
                                            const nameEng = (c.name || '').toUpperCase();
                                            const nameJa = c.nameJa || '';
                                            return isDDArchetype(c) && (nameEng.includes('CONTRACT') || nameJa.includes('契約書'));
                                        });

                                        if (freshGY.length > 0) {
                                            s.startSearch(
                                                (card: any) => freshGY.includes(card.id),
                                                (selectedId: string) => {
                                                    const s2 = useGameStore.getState();
                                                    const currentEmpty = s2.spellTrapZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                                    if (currentEmpty.length === 0) {
                                                        useGameStore.setState({ isBatching: false });
                                                        useGameStore.getState().pushHistory(true);
                                                        useGameStore.getState().processUiQueue();
                                                        return;
                                                    }

                                                    s2.startZoneSelection(
                                                        formatLog('prompt_select_zone'),
                                                        (t: string, i: number) => t === 'SPELL_TRAP_ZONE' && currentEmpty.includes(i),
                                                        (t: string, i: number) => {
                                                            const s3 = useGameStore.getState();
                                                            s3.moveCard(selectedId, t as any, i, 'GRAVEYARD', false, true, undefined, true);
                                                            s3.addLog(formatLog('log_c044_effect', { card: getCardName(s3.cards[selectedId], s3.language) }));
                                                            useGameStore.setState({ isBatching: false });
                                                            s3.pushHistory(true);
                                                            s3.processUiQueue();
                                                        }
                                                    );
                                                },
                                                formatLog('prompt_select_card'),
                                                freshGY
                                            );
                                        } else {
                                            useGameStore.setState({ isBatching: false });
                                            useGameStore.getState().pushHistory(true);
                                            useGameStore.getState().processUiQueue();
                                        }
                                }
                            );
                        }
                    }, false, selfId
                );
            }
        }
    },
    'c042': (store, selfId, fromLocation) => {
        if (store.fieldZone === selfId) {
            // HOPT Check
            if (store.turnEffectUsage['c042_opt']) return;

            // Droll Check
            if (useGameStore.getState().drollActive) {
                store.addLog(formatLog('log_droll_blocked'));
                return;
            }

            // Only trigger on manual activation (fromLocation is undefined) or initial activation from HAND
            const isInitialActivation = !fromLocation || fromLocation === 'HAND';
            if (!isInitialActivation) return;

            // Check if there are valid targets in the deck
            const hasTarget = store.deck.some((id: string) => {
                const c = store.cards[id];
                return c && c.type === 'MONSTER' && (c.cardId === 'c004' || c.cardId === 'c009');
            });
            if (!hasTarget) return;

            // 1. Initial Prompt with Ash Blossom check
            store.startEffectSelection(
                store.language === 'ja' ? '「ナイトメア・スローン」の効果を発動しますか？' : 'Activate the effect of "Nightmare Throne"?',
                [
                    { label: store.language === 'ja' ? 'はい' : 'Yes', value: 'yes' },
                    { label: store.language === 'ja' ? 'いいえ' : 'No', value: 'no' }
                ],
                (activationChoice: string, isNegated?: boolean) => {
                    if (activationChoice !== 'yes') return;

                    // Consumes HOPT since activation occurred
                    useGameStore.getState().addTurnEffectUsage('c042_opt', selfId);

                    if (isNegated) {
                        useGameStore.getState().addLog(formatLog('log_c042_negated'));
                        return;
                    }

                    if (activationChoice === 'yes') {
                        // 2. Deck Search (Select card)
                        store.startSearch(
                            (card: any) => card.type === 'MONSTER' && (card.cardId === 'c004' || card.cardId === 'c009'),
                            (selectedId: string) => {
                                // 3. Selection Prompt (Add to hand or destroy)
                                store.startEffectSelection(
                                    formatLog('prompt_throne_search'),
                                    [
                                        { label: formatLog('label_throne_search'), value: 'search' },
                                        { label: formatLog('label_throne_destroy'), value: 'destroy' }
                                    ],
                                    (choice: string) => {
                                        const freshState = useGameStore.getState();
                                        const cardName = getCardName(freshState.cards[selectedId], freshState.language);
                                        if (choice === 'search') {
                                            useGameStore.getState().moveCard(selectedId, 'HAND', undefined, undefined, false, false, undefined, true);
                                            useGameStore.getState().addLog(formatLog('log_c042_effect_search', { card: cardName }));
                                        } else if (choice === 'destroy') {
                                            useGameStore.getState().moveCard(selectedId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);
                                            useGameStore.getState().addLog(formatLog('log_c042_effect_destroy', { card: cardName }));
                                        }
                                    },
                                    false, // No more Ash Blossom check in sub-choice
                                    selfId
                                );
                            },
                            formatLog('prompt_select_card')
                        );
                    }
                },
                true, // canAshBlossom (Triggers Ash Blossom on initial activation!)
                selfId
            );
        }
    },
    'c043': (store, selfId, fromLocation) => {
        if (store.spellTrapZones.includes(selfId)) {
            // HOPT Check
            if (store.turnEffectUsage['c043_opt']) return;

            // Only trigger on manual activation (fromLocation is undefined) or initial activation from HAND
            const isInitialActivation = !fromLocation || fromLocation === 'HAND';
            if (!isInitialActivation) return;

            // Check if we have cost
            const validCostIds = store.hand.filter((id: string) => id !== selfId);
            if (validCostIds.length === 0) return;

            if (fromLocation === 'HAND') {
                useGameStore.getState().pushHistory(true);
            }

            // 1. Select card from Hand as cost
            store.startSearch(
                (card: any) => true,
                (costId: string) => {
                    const freshState1 = useGameStore.getState();
                    const costCard = freshState1.cards[costId];
                    const costCardName = getCardName(costCard, freshState1.language);

                    // Pay cost (move to GY)
                    useGameStore.getState().moveCard(costId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);

                    // Check if we have targets in GY
                    const level8Ids = ['c008', 'c010', 'c012', 'c030'];
                    const freshState2 = useGameStore.getState();
                    const hasGraveTarget = freshState2.graveyard.some((id: string) => {
                        const c = freshState2.cards[id];
                        return c && level8Ids.includes(c.cardId);
                    });

                    // Build options
                    const options = [
                        { label: formatLog('label_occultism_deck'), value: 'deck' }
                    ];
                    if (hasGraveTarget) {
                        options.push({ label: formatLog('label_occultism_gy'), value: 'gy' });
                    }

                    // 2. Select effect and check Ash Blossom
                    store.startEffectSelection(
                        formatLog('prompt_occultism_choice'),
                        options,
                        (choice: string, isNegated?: boolean) => {
                            // Consume HOPT
                            useGameStore.getState().addTurnEffectUsage('c043_opt', selfId);

                            // Retrospectively remove the 'Place' and 'Ash' logs to keep history clean
                            useGameStore.setState(s => {
                                const ashLog = formatLog('log_ash_blossom_negated');
                                const cardName = getCardName(s.cards[selfId], s.language);
                                return {
                                    logs: s.logs.filter(l => !(l.includes(cardName) && l.includes('置く')) && l !== ashLog)
                                };
                            });

                            if (isNegated) {
                                useGameStore.getState().moveCard(selfId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);
                                useGameStore.getState().addLog(formatLog('log_c043_negated', { cost: costCardName }));
                                return;
                            }

                            if (choice === 'deck') {
                                // Search from Deck
                                store.startSearch(
                                    (card: any) => card.type === 'MONSTER' && card.level === 8 && level8Ids.includes(card.cardId),
                                    (selectedId: string) => {
                                        const freshState3 = useGameStore.getState();
                                        const cardName = getCardName(freshState3.cards[selectedId], freshState3.language);
                                        useGameStore.getState().moveCard(selectedId, 'HAND', undefined, undefined, false, false, undefined, true);
                                        useGameStore.getState().moveCard(selfId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);
                                        useGameStore.getState().addLog(formatLog('log_c043_effect_search', { card: cardName, cost: costCardName }));
                                    },
                                    formatLog('prompt_occultism_select_deck')
                                );
                            } else if (choice === 'gy') {
                                // Salvage from GY
                                store.startSearch(
                                    (card: any) => card.type === 'MONSTER' && card.level === 8 && level8Ids.includes(card.cardId),
                                    (selectedId: string) => {
                                        const freshState4 = useGameStore.getState();
                                        const cardName = getCardName(freshState4.cards[selectedId], freshState4.language);
                                        useGameStore.getState().moveCard(selectedId, 'HAND', undefined, undefined, false, false, undefined, true);
                                        useGameStore.getState().moveCard(selfId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);
                                        useGameStore.getState().addLog(formatLog('log_c043_effect_salvage', { card: cardName, cost: costCardName }));
                                    },
                                    formatLog('prompt_occultism_select_gy'),
                                    useGameStore.getState().graveyard
                                );
                            }
                        },
                        true, // canAshBlossom
                        selfId
                    );
                },
                formatLog('prompt_occultism_cost'),
                validCostIds
            );
        }
    },
    'c046': (store, selfId, fromLocation) => {
        // Muckraker From the Underworld (c046) effect logic
        if (fromLocation) return; // Manual activation only

        const state = useGameStore.getState();
        const isOnField = state.monsterZones.includes(selfId) || state.extraMonsterZones.includes(selfId);
        if (!isOnField) return;

        const hasHopt = (state.turnEffectUsage['c046'] || 0) > 0;
        if (hasHopt) {
            state.addLog(formatLog('log_hopt_used', { card: getCardName(state.cards[selfId], state.language) }));
            return;
        }

        // Conditions: 1+ card in Hand, 1+ DD monster in GY
        const handCandidates = state.hand;
        const gyCandidates = state.graveyard.filter((id: string) => {
            const c = state.cards[id];
            return c && c.type === 'MONSTER' && c.name.includes('DD');
        });

        if (handCandidates.length < 1 || gyCandidates.length < 1) {
            state.addLog(formatLog('log_error_condition'));
            return;
        }

        // Confirm Activation to allow Opponent Hand Trap Interruptions (e.g. Dominus Impulse)
        store.startEffectSelection(
            store.language === 'ja'
                ? '「魔界特派員デスキャスター」の効果を発動し、墓地の「DD」モンスターを特殊召喚しますか？'
                : 'Activate "Muckraker From the Underworld" to Special Summon a "DD" monster from GY?',
            [{ label: store.language === 'ja' ? 'はい' : 'Yes', value: 'yes' }, { label: store.language === 'ja' ? 'いいえ' : 'No', value: 'no' }],
            (choice: string, isNegated?: boolean) => {
                if (choice === 'yes') {
                    if (isNegated) {
                        useGameStore.setState({ isBatching: true });
                        try {
                            const sTemp = useGameStore.getState();
                            sTemp.addTurnEffectUsage('c046', selfId);
                        } finally {
                            useGameStore.setState({ isBatching: false });
                            useGameStore.getState().processUiQueue();
                        }
                        return;
                    }

                    useGameStore.setState({ isHistoryBatching: true });

                    // Step 1: Select DD monster from GY to Special Summon
                    const sSearch = useGameStore.getState();
                    sSearch.startSearch(
                        (c: any) => c.type === 'MONSTER' && c.name.includes('DD'),
                        (targetId: string) => {
                            // Step 2: Discard 1 card from Hand
                            const s2 = useGameStore.getState();
                            s2.startTargeting(
                                (c) => s2.hand.includes(c.id),
                                (discardId: string) => {
                                    const s3 = useGameStore.getState();
                                    const targetCard = s3.cards[targetId];
                                    const discardCard = s3.cards[discardId];

                                    const targetName = getCardName(targetCard, s3.language);
                                    const discardName = getCardName(discardCard, s3.language);

                                    // Move discarded card to GY
                                    s3.moveCard(discardId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);

                                    // Step 3: Choose zone for Special Summon
                                    const placeFilter = (type: any, index: any) => {
                                        const currentStore = useGameStore.getState();
                                        return type === 'MONSTER_ZONE' && currentStore.monsterZones[index] === null;
                                    };

                                    s3.startZoneSelection(
                                        s3.language === 'ja' ? '特殊召喚するゾーンを選択してください' : 'Select zone to Special Summon',
                                        placeFilter,
                                        (zoneType: any, zoneIndex: any) => {
                                            const s4 = useGameStore.getState();
                                            // Special Summon target from GY to zone
                                            s4.moveCard(targetId, zoneType, zoneIndex, undefined, false, false, undefined, true);
                                            
                                            s4.addTurnEffectUsage('c046', selfId);

                                            // Add Log
                                            s4.addLog(formatLog('log_c046_effect', { target: targetName, discard: discardName }));
                                            
                                            useGameStore.setState({ isHistoryBatching: false });
                                            s4.pushHistory(true);
                                            s4.processUiQueue();
                                        }
                                    );
                                }
                            );
                        },
                        sSearch.language === 'ja' ? '特殊召喚する「DD」モンスターを選択してください' : 'Select "DD" monster to Special Summon',
                        gyCandidates
                    );
                }
            },
            false,
            selfId
        );
    },
    'c008': (store, selfId, fromLocation) => {
        // Abyss Ragnarok
        const isMonster = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);
        const isPZone = store.spellTrapZones.includes(selfId);

        if (isMonster) {
            // (1) If Summoned: SS "DDD"
            if (fromLocation && fromLocation !== 'TRIGGER') {
                const name = store.cards[selfId].name;
                const usageKey = `${name}_summon_opt`;
                const hasTarget = store.graveyard.some((id: string) => {
                    const c = store.cards[id];
                    return c && (c.name.includes('DDD') || (c.nameJa && c.nameJa.includes('DDD'))) && c.type === 'MONSTER';
                });

                if (hasTarget && !store.turnEffectUsage[usageKey]) {
                    store.startEffectSelection(formatLog('prompt_ragnarok_gy_ss', { card: getCardName(store.cards[selfId], store.language) }), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                        if (choice === 'yes' && isNegated) { store.addTurnEffectUsage(usageKey); return; }
                        if (isNegated) return;
                        // Cleanup triggers
                        useGameStore.setState(prev => ({ triggerCandidates: prev.triggerCandidates.filter(id => id !== selfId) }));

                        if (choice === 'yes') {
                            store.startSearch(
                                (c: any) => store.graveyard.includes(c.id) && (c.name.includes('DDD') || (c.nameJa && c.nameJa.includes('DDD'))) && c.type === 'MONSTER',
                                (tid: string) => {
                                    const emptyIndices = store.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                    if (emptyIndices.length > 0) {
                                        store.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                                            const targetName = getCardName(store.cards[tid], store.language);
                                            const sourceName = getCardName(store.cards[selfId], store.language);
                                            useGameStore.getState().moveCard(tid, 'MONSTER_ZONE', i, 'GRAVEYARD', false, true, undefined, true);
                                            store.addLog(formatLog('log_ragnarok_ss', { card: targetName, source: sourceName }));
                                            store.addTurnEffectUsage(usageKey);
                                            useGameStore.getState().pushHistory(true);
                                        });
                                    }
                                },
                                formatLog('prompt_select_lv8_ddd'), // Or general DDD
                                store.graveyard
                            );
                        }
                    }, false, selfId);
                }
            }
        }

        if (isPZone) {
            if (fromLocation && fromLocation !== 'TRIGGER') return;

            const name = store.cards[selfId].name;
            const usageKey = `${name}_peffect_opt`;
            if (store.turnEffectUsage[usageKey]) {
                if (fromLocation !== 'TRIGGER') store.addLog(formatLog('log_error_condition'));
                useGameStore.setState(prev => ({ triggerCandidates: prev.triggerCandidates.filter(id => id !== selfId) }));
                return;
            }

            const hasTarget = store.graveyard.some((id: string) => isDDArchetype(store.cards[id]) && store.cards[id].type === 'MONSTER');
            if (hasTarget) {
                store.startEffectSelection(formatLog('prompt_ragnarok_p_ss'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                    if (choice === 'yes' && isNegated) { store.addTurnEffectUsage(usageKey); return; }
                    if (isNegated) return;
                    // Cleanup pending trigger
                    useGameStore.setState(prev => ({ triggerCandidates: prev.triggerCandidates.filter(id => id !== selfId) }));

                    if (choice === 'yes') {
                        // Mark usage early to prevent re-triggering during resolution
                        store.addTurnEffectUsage(usageKey);

                        store.startSearch(
                            (c: any) => {
                                const s = useGameStore.getState();
                                return s.graveyard.includes(c.id) && isDDArchetype(c) && c.type === 'MONSTER';
                            },
                            (tid: string) => {
                                const s2 = useGameStore.getState();
                                const emptyIndices = s2.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                if (emptyIndices.length > 0) {
                                    s2.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                                        const s3 = useGameStore.getState();
                                        const targetName = getCardName(store.cards[tid], s3.language);
                                        s3.moveCard(tid, 'MONSTER_ZONE', i, 'GRAVEYARD', false, true, undefined, true);
                                        s3.changeLP(-1000);
                                        useGameStore.setState({ isTellBuffActive: true });
                                        s3.addLog(formatLog('log_ragnarok_p_simplified', { card: targetName, damage: '1000' }));
                                        // Trigger Orthros (c011) if in Hand
                                        const s4 = useGameStore.getState();
                                        const orthros = s4.hand.find((id: string) => s4.cards[id].cardId === 'c011');
                                        if (orthros) {
                                            useGameStore.setState(prev => ({ triggerCandidates: [...prev.triggerCandidates, orthros] }));
                                        }
                                        useGameStore.getState().pushHistory(true);
                                    });
                                }
                            },
                            'Select "DD" in GY',
                            store.graveyard
                        );
                    }
                }, false, selfId);
            }
        }
    },
    // DD Savant Copernicus Logic (c009)
    'c009': (store, selfId, fromLocation) => {
        // [Monster Effect] If Summoned: Send DD/Contract to GY
        if (store.monsterZones.includes(selfId) && fromLocation) {
            // HOPT Check (Manual because exempt from moveCard for cancellation)
            if (store.turnEffectUsage['c009']) return;

            store.startEffectSelection(formatLog('prompt_copernicus_dump'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (choice === 'yes') {
                    store.addTurnEffectUsage('c009'); // Record usage even if negated
                    if (isNegated) return;
                    store.startSearch(
                        (c: any) => isDDArchetype(c) && c.id !== selfId,
                        (id: string) => {
                            store.moveCard(id, 'GRAVEYARD', 0, undefined, true, false, undefined, true);
                            const cardName = getCardName(store.cards[id], store.language);
                            store.addLog(formatLog('log_copernicus_dump', { card: cardName }));
                            useGameStore.getState().pushHistory(true);
                        },
                        formatLog('prompt_select_card'),
                        store.deck
                    );
                }
            }, true, selfId);
        }
    },
    // DD Count Surveyor Logic (c012)
    'c012': (store, selfId, fromLocation, summonVariant) => {
        const inHand = store.hand.includes(selfId);
        const inMZ = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);

        // [Hand Effect]
        if (inHand && !inMZ && !fromLocation && !store.isHistoryBatching && summonVariant !== 'PENDULUM' && !store.isBatching && !store.isPendulumSummoning && !store.isPendulumProcessing) {
            if (!store.turnEffectUsage['c012_hand_ss']) {
                store.startEffectSelection(formatLog('prompt_count_surveyor_hand_ss'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                    if (choice === 'yes' && isNegated) { store.addTurnEffectUsage('c012_hand_ss', selfId); return; }
                    if (isNegated) return;
                    if (choice === 'yes') {
                        const currentStore = useGameStore.getState();
                        const handDD = currentStore.hand.filter(id => id !== selfId && isDDArchetype(currentStore.cards[id]) && currentStore.cards[id].type === 'MONSTER');

                        if (handDD.length === 0) {
                            currentStore.addLog(formatLog('log_error_condition'));
                            return;
                        }

                        currentStore.startSearch(
                            (c: any) => handDD.includes(c.id),
                            (discardId: string) => {
                                // Start Batching to order triggers: Discard (Scale) -> Summon (Count)
                                useGameStore.setState({ isBatching: true });
                                try {
                                    useGameStore.getState().addTurnEffectUsage('c012_hand_ss', selfId);
                                    const cs = useGameStore.getState();

                                    // 1. Discard Cost
                                    const costName = getCardName(cs.cards[discardId], cs.language);
                                    cs.moveCard(discardId, 'GRAVEYARD', 0, undefined, false, false, undefined, true);


                                    // 2. SS Self
                                    const emptyIndices = cs.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                    if (emptyIndices.length > 0) {
                                        cs.startZoneSelection(formatLog('prompt_select_zone'), (t: string, zi: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(zi), (t: string, zi: number) => {
                                            const finalState = useGameStore.getState();
                                            finalState.moveCard(selfId, 'MONSTER_ZONE', zi, 'HAND', true, true, `mats:コスト：${costName}`);
                                            // Log handled by moveCard


                                            // 3. Process Batch
                                            console.log('c012 Batch End - Pushing History');
                                            useGameStore.setState({ isBatching: false });
                                            finalState.pushHistory(true); // Ensure snapshot is saved
                                            finalState.processPendingEffects();
                                            finalState.processUiQueue();
                                        });
                                    } else {
                                        cs.addLog(formatLog('err_count_surveyor_no_zone'));
                                        useGameStore.setState({ isBatching: false });
                                        cs.processUiQueue();
                                    }
                                } catch (e) {
                                    console.error(e);
                                    useGameStore.setState({ isBatching: false });
                                }
                            },
                            formatLog('prompt_discard_dd_hand'),
                            handDD
                        );
                    }
                }, false, selfId);
            }
            return;
        }
        // [Monster Effect] If Summoned: Add 0/0 DD (Separate HOPT from SS effect)
        // Use a slight timeout or ensure we check the freshest state to avoid closure issues
        const freshState = useGameStore.getState();
        // [Monster Effect] If Summoned: Add 0/0 DD
        if (inMZ && fromLocation) {
            // Check HOPT for search effect separately
            if (freshState.turnEffectUsage['c012_search']) {
                freshState.addLog(formatLog('log_hopt_used', { card: getCardName(freshState.cards[selfId], freshState.language) }));
                return;
            }
            // Droll & Lock Bird check (no confirmation dialog needed)
            if (useGameStore.getState().drollActive) {
                store.addLog(formatLog('log_droll_blocked'));
                return;
            }
            store.startEffectSelection(formatLog('prompt_count_surveyor_search_0'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (choice === 'yes') {
                    if (isNegated) {
                        useGameStore.getState().addTurnEffectUsage('c012_search', selfId);
                        return;
                    }
                    useGameStore.getState().addTurnEffectUsage('c012_search', selfId); // Mark search effect used
                    store.startSearch(
                        (c: any) => isDDArchetype(c) && (c.attack === 0 || c.defense === 0),
                        (id: string) => {
                            // Use specific log for Count Surveyor
                            const s = useGameStore.getState();
                            const cardName = getCardName(s.cards[id], s.language);
                            s.moveCard(id, 'HAND', 0, undefined, false, false, undefined, true);
                            s.addLog(formatLog('log_count_surveyor_search', { card: cardName }));
                        },
                        formatLog('prompt_select_0_dd'),
                        store.deck
                    );
                }
            }, true, selfId);

        }

    },
    // DD Gryphon Logic (c013)
    'c013': (store, selfId, fromLocation, summonVariant) => {
        // [Hand Effect] SS from Hand
        // Allow activation if triggered manually (!fromLocation) OR if explicitly moved from 'HAND' (fromLocation === 'HAND')

        const inHand = store.hand.includes(selfId);
        const inMZ = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);
        const inGY = store.graveyard.includes(selfId);
        const inED = store.extraDeck.includes(selfId);
        const inSTZ = store.spellTrapZones.includes(selfId);

        // [Hand Effect] SS from Hand
        if (inHand && !inMZ && !inGY && !inED && !fromLocation && !store.isHistoryBatching && summonVariant !== 'PENDULUM' && !store.isBatching && !store.isPendulumSummoning && !store.isPendulumProcessing) {
            if (store.turnEffectUsage['c013_hand_ss']) return;

            // Check if we control a "DD" Monster
            const hasDD = store.monsterZones.some((id: string | null) => id && isDDArchetype(store.cards[id])) ||
                store.extraMonsterZones.some((id: string | null) => id && isDDArchetype(store.cards[id]));

            if (!hasDD) return;

            store.startEffectSelection(formatLog('prompt_gryphon_hand_ss'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (choice === 'yes' && isNegated) { store.addTurnEffectUsage('c013_hand_ss', selfId); return; }
                if (isNegated) return;
                if (choice === 'yes') {
                    const emptyIndices = store.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                    if (emptyIndices.length > 0) {
                        store.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                            store.addTurnEffectUsage('c013_hand_ss', selfId); // Mark used
                            const s = useGameStore.getState();
                            const cardName = getCardName(s.cards[selfId], s.language);
                            s.moveCard(selfId, 'MONSTER_ZONE', i, 'HAND', false, true, undefined, true);
                            s.addLog(formatLog('log_gryphon_hand_ss', { card: cardName }));
                            useGameStore.getState().pushHistory(true);
                        });
                    }
                }
            }, true, selfId);
            return;
        }
        // [P-Effect] Target Fiend; ATK+2000, Destroy this.
        // Condition: You can only use this effect if you have a "Dark Contract" card in your GY or Field.
        if (store.spellTrapZones.includes(selfId)) {
            if (fromLocation) return;

            // Check for Dark Contract in Field (S/T Zone, Field Zone) or GY
            const hasContract = [...store.spellTrapZones, store.fieldZone, ...store.graveyard]
                .some(id => id && isDDArchetype(store.cards[id]));

            if (!hasContract) {
                store.addLog(formatLog('log_error_condition'));
                return;
            }

            store.startEffectSelection(formatLog('prompt_gryphon_p_atk_up'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                if (choice === 'yes') {
                    // Target: "DD" Monster on FIELD (Monster Zones or Extra Monster Zones). NOT P-Zones.
                    store.startTargeting(
                        (c: any) => {
                            const onField = store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id);
                            return onField && isDDArchetype(c);
                        },
                        (tid: string) => {
                            store.addTurnEffectUsage('c013_p', selfId);
                            store.modifyCardProperty(tid, 'attack', 2000, 'add');
                            useGameStore.setState({ lastEffectSourceId: selfId });
                            store.addLog(formatLog('log_gryphon_p_destroy', { card: getCardName(store.cards[selfId], store.language) }));
                            store.moveCard(selfId, 'EXTRA_DECK', 0, undefined, false, false, undefined, true);
                        }
                    );
                }
            }, true, selfId);
            return;
        }

        // [Monster Effect] If Pendulum Summoned: Discard DD/Contract -> Draw 1
        // Condition: "If this card is Pendulum Summoned"
        // We detect this via the transient flag 'isPendulumSummoned' set by moveCard during P-Summon.
        if (store.monsterZones.includes(selfId) && store.cardFlags[selfId]?.includes('isPendulumSummoned')) {
            // Check hand candidates BEFORE showing the dialog
            const handCandidates = store.hand.filter((id: string) => {
                const c = store.cards[id];
                return isDDArchetype(c);
            });

            if (handCandidates.length === 0) {
                // No cards to discard, effect cannot activate
                return;
            }

            store.startEffectSelection(formatLog('prompt_gryphon_draw'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (choice === 'yes') {
                    if (isNegated) {
                        useGameStore.getState().addTurnEffectUsage('c013_psummon', selfId);
                        return;
                    }
                    if (handCandidates.length === 0) {
                        store.addLog(formatLog('log_error_condition'));
                        return;
                    }

                    store.startSearch(
                        (c: any) => handCandidates.includes(c.id),
                        (discardId: string) => {
                            useGameStore.getState().addTurnEffectUsage('c013_psummon', selfId);
                            const s = useGameStore.getState();
                            const discardedCardName = getCardName(s.cards[discardId], s.language);
                            s.moveCard(discardId, 'GRAVEYARD', 0, undefined, false, false, undefined, true);

                            // Effect: Draw 1
                            s.drawCard(true);
                            s.addLog(formatLog('log_gryphon_psummon_eff', { discarded: discardedCardName }));
                        },
                        formatLog('prompt_discard_card'),
                        handCandidates
                    );
                }
            }, true, selfId);
        }

        // [Monster Effect] If SS from GY -> Add DD
        if (store.monsterZones.includes(selfId) && fromLocation === 'GRAVEYARD') {
            if (store.turnEffectUsage['c013_gy']) return;
            store.startEffectSelection(formatLog('prompt_gryphon_gy_return'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                if (choice === 'yes') {
                    store.addTurnEffectUsage('c013_gy', selfId);
                    store.startSearch(
                        (c: any) => {
                            if (!isDDArchetype(c)) return false;
                            const nameEng = (c.name || '').toUpperCase();
                            const nameJa = c.nameJa || '';
                            const isContract = nameEng.includes('CONTRACT') || nameJa.includes('契約書');
                            return !isContract || c.cardId === 'c034';
                        },
                        (id: string) => {
                            const s = useGameStore.getState();
                            const cardName = getCardName(s.cards[id], s.language);
                            s.moveCard(id, 'HAND', undefined, undefined, false, false, undefined, true);
                            s.addLog(formatLog('log_gryphon_search', { card: cardName }));
                        }
                    );
                }
            }, true, selfId); // Added canAshBlossom: true
        }
    },

    // DD Savant Thomas Logic (c010)
    'c010': (store, selfId, fromLocation) => {
        // [P-Effect] Add face-up "DD" P-Monster from Extra Deck to Hand.
        if (store.spellTrapZones.includes(selfId)) {
            if (fromLocation) return;
            if (store.turnEffectUsage['c010_p']) {
                store.addLog(formatLog('log_hopt_used', { card: getCardName(store.cards[selfId], store.language) }));
                return;
            }
            store.startEffectSelection(formatLog('prompt_thomas_p_return'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                if (choice === 'yes') {
                    store.startSearch(
                        (c: any) => {
                            const st = c.subType || '';
                            const isEDType = st.includes('FUSION') || st.includes('SYNCHRO') || st.includes('XYZ') || st.includes('LINK');
                            return isDDArchetype(c) && st.includes('PENDULUM') && !isEDType;
                        },
                        (id: string) => {
                            const s = useGameStore.getState();
                            const cardName = getCardName(s.cards[id], s.language);
                            s.moveCard(id, 'HAND', 0, undefined, false, false, undefined, true);
                            s.addLog(formatLog('log_thomas_p_recovery', { card: cardName }));
                            s.addTurnEffectUsage('c010_p', selfId);
                            s.pushHistory(true);
                        },
                        formatLog('prompt_select_card'),
                        store.extraDeck
                    );
                }
            }, false, selfId); // P-Effect: Ash Blossom cannot be used
            return;
        }
        // [Monster Effect] Target P-Zone card -> Destroy -> SS Lv8 DDD from Deck
        if (store.monsterZones.includes(selfId)) {
            if (fromLocation) return; // Manual Activation only
            if (store.turnEffectUsage['c010_m']) {
                store.addLog(formatLog('log_hopt_used', { card: getCardName(store.cards[selfId], store.language) }));
                return;
            }
            store.startEffectSelection(formatLog('prompt_thomas_ss'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                if (choice === 'yes') {
                    store.startTargeting(
                        (c: any) => {
                            const idx = store.spellTrapZones.indexOf(c.id);
                            const isPZone = idx === 0 || idx === 4;
                            const isPendulum = c.subType?.includes('PENDULUM');
                            return isPZone && isPendulum;
                        },
                        (tid: string) => {
                            const destroyedCardName = getCardName(store.cards[tid], store.language);
                            useGameStore.setState({ lastEffectSourceId: selfId, isBatching: true });
                            // store.addLog(formatLog('log_destroy', { card: destroyedCardName })); // Suppressed
                            useGameStore.setState({ lastEffectSourceId: selfId });
                            store.moveCard(tid, 'GRAVEYARD', 0, undefined, false, false, undefined, true); // skipLog: true
                            store.addTurnEffectUsage('c010_m', selfId);

                            store.startSearch(
                                (c: any) => c.name.includes('DDD') && c.level === 8,
                                (deckId: string) => {
                                    const emptyIndices = store.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                    if (emptyIndices.length > 0) {
                                        store.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                                            const s = useGameStore.getState();
                                            const summonedCardName = getCardName(s.cards[deckId], s.language);
                                            // Negate effects and set level 8
                                            const mods = { ...s.cardPropertyModifiers };
                                            mods[deckId] = { isNegated: true, level: 8 };
                                            useGameStore.setState({ cardPropertyModifiers: mods });

                                            store.moveCard(deckId, 'MONSTER_ZONE', i, undefined, false, true, undefined, true); // SS skipLog: true
                                            store.addLog(formatLog('log_thomas_ss_eff', { target: summonedCardName, destroyed: destroyedCardName }));
                                            useGameStore.getState().pushHistory(true);

                                            // Resolution complete: process deferred triggers (Surveyor etc.) then end batching
                                            store.processPendingEffects();
                                            useGameStore.setState({ isBatching: false });
                                            store.processUiQueue();
                                        });
                                    }
                                },
                                formatLog('prompt_select_lv8_ddd'),
                                store.deck
                            );
                        }
                    );
                }
            }, true, selfId);
        }
    },

    // DD Orthros Logic (c011)
    'c011': (store, selfId, fromLocation, summonVariant) => {
        // [P-Effect] Target 1 DD/Contract + 1 S/T -> Destroy
        // Activated when in Spell/Trap Zone (P-Zone)
        if (store.spellTrapZones.includes(selfId)) {
            // Prevent auto-trigger if just placed? Typically P-Effects are Ignition-like.
            if (fromLocation) return;

            store.startEffectSelection(formatLog('prompt_orthros_p_destroy'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                if (choice === 'yes') {
                    useGameStore.setState({ lastEffectSourceId: selfId });
                    store.startTargeting(
                        (c: any) => {
                            const isOnField = store.monsterZones.includes(c.id) ||
                                store.extraMonsterZones.includes(c.id) ||
                                store.spellTrapZones.includes(c.id) ||
                                store.fieldZone === c.id;
                            return isOnField && isDDArchetype(c) && c.id !== selfId;
                        },
                        (tid1: string) => {
                            store.startTargeting(
                                (c: any) => (store.spellTrapZones.includes(c.id) || store.fieldZone === c.id) && c.id !== tid1,
                                (tid2: string) => {
                                    // Set Source ID right before each move to ensure Machinex sees it
                                    // Set Source ID right before each move to ensure Machinex sees it
                                    store.addTurnEffectUsage('c011', selfId);
                                    store.addLog(formatLog('log_orthros_destroy', { card: getCardName(store.cards[tid1], store.language), target: getCardName(store.cards[tid2], store.language) }));
                                    // Use batching to ensure both cards are in GY before triggers run
                                    const wasBatching = store.isBatching;
                                    if (!wasBatching) useGameStore.setState({ isBatching: true });
                                    try {
                                        useGameStore.setState({ lastEffectSourceId: selfId });
                                        store.moveCard(tid1, 'GRAVEYARD', 0, undefined, true, false, undefined, true, true);
                                        useGameStore.setState({ lastEffectSourceId: selfId });
                                        store.moveCard(tid2, 'GRAVEYARD', 0, undefined, true, false, undefined, true, true);
                                    } finally {
                                        if (!wasBatching) {
                                            useGameStore.setState({ isBatching: false });
                                            useGameStore.getState().pushHistory(true);
                                            useGameStore.getState().processPendingEffects();
                                            useGameStore.getState().processUiQueue();
                                        }
                                    }
                                }
                            );
                        }
                    );
                }
            }, false, selfId); // P-Effect: Ash Blossom cannot be used
            return;
        }

        // [Monster Effect] Special Summon when taking damage (or triggered by Gilgamesh/Ragnarok as per user request)
        // User requested: If Orthros is in Hand, it glows Green when Gilgamesh/Ragnarok activates.
        // Clicking it triggers SS.
        // The trigger system calls EFFECT_LOGIC with fromLocation='TRIGGER'.
        const inHand = store.hand.includes(selfId);
        const inMZ = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);

        if (inHand && !inMZ && fromLocation === 'TRIGGER' && summonVariant !== 'PENDULUM' && !store.isBatching && !store.isPendulumSummoning && !store.isPendulumProcessing) {
            store.startEffectSelection(formatLog('prompt_orthros_hand_ss'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (isNegated) return;
                if (choice === 'yes') {
                    // SS from Hand
                    // Check empty zones
                    const currentStore = useGameStore.getState();
                    const emptyIndices = currentStore.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                    if (emptyIndices.length > 0) {
                        currentStore.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                            useGameStore.getState().moveCard(selfId, 'MONSTER_ZONE', i, 'HAND', true, true, undefined, true);
                            useGameStore.getState().addLog(formatLog('log_orthros_hand_ss'));
                            useGameStore.getState().addTurnEffectUsage('c011_hand_ss', selfId);
                            useGameStore.getState().pushHistory(true);
                        });
                    } else {
                        currentStore.addLog(formatLog('log_orthros_no_empty_zone'));
                    }
                }
            }, false, selfId);
        }
    },
    // DD Scale Surveyor Logic (c014)
    'c014': (store, selfId, fromLocation, summonVariant) => {
        // [Hand Effect] If control "DD" P-Monster Card, SS from Hand
        const inHand = store.hand.includes(selfId);
        const inMZ = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);
        const inSTZ = store.spellTrapZones.includes(selfId);

        // [Hand Effect]
        if (inHand && !inMZ && !inSTZ && !fromLocation && !store.isHistoryBatching && summonVariant !== 'PENDULUM' && !store.isBatching && !store.isPendulumSummoning && !store.isPendulumProcessing) { // Removed store.isDragging check
            if (store.turnEffectUsage['c014_hand_ss']) { // Corrected usage key from c012 to c014
                store.addLog(formatLog('log_error_condition'));
                return;
            }

            // Check if user controls any DD P-Monster Card (Monster Zone or P-Zone)
            const hasDDPCard = [...store.monsterZones, ...store.extraMonsterZones, store.spellTrapZones[0], store.spellTrapZones[4]].some(id =>
                id && isDDArchetype(store.cards[id]) && (store.cards[id].subType?.includes('PENDULUM'))
            );

            if (!hasDDPCard) {
                store.addLog(formatLog('log_error_condition'));
                return;
            }

            store.startEffectSelection(formatLog('prompt_scale_surveyor_ss'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (choice === 'yes' && isNegated) { store.addTurnEffectUsage('c014_hand_ss'); return; }
                if (isNegated) return;
                if (choice === 'yes') {
                    const emptyIndices = store.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                    if (emptyIndices.length > 0) {
                        store.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                            store.addTurnEffectUsage('c014_hand_ss');
                            const s = useGameStore.getState();
                            const cardName = getCardName(s.cards[selfId], s.language);
                            s.moveCard(selfId, 'MONSTER_ZONE', i, 'HAND', false, true, undefined, true);
                            s.addLog(formatLog('log_scale_surveyor_hand_ss', { card: cardName }));
                            useGameStore.getState().pushHistory(true);
                        });
                    } else {
                        store.addLog(formatLog('log_error_zone'));
                    }
                }
            }, false, selfId);
            return;
        }

        // [Monster Effect] Ignition: Change Level to 4
        if (inMZ && !fromLocation) {
            if (store.turnEffectUsage['c014_level_change']) {
                store.addLog(store.language === 'ja' ? 'この効果は既に発動しています。' : 'Effect condition not met.');
                return;
            }

            store.startEffectSelection(formatLog('prompt_scale_surveyor_level_change'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                if (choice === 'yes') {
                    store.addTurnEffectUsage('c014_level_change', selfId);
                    store.modifyCardProperty(selfId, 'level', 4, 'set');
                    store.addLog(formatLog('log_scale_surveyor_level_changed'));
                    // Explicitly mark as activated so the wrapper (if used) or our manual check sees it
                    useGameStore.setState({ isEffectActivated: true });
                }
            }, false, selfId);
            return;
        }

        // [Trigger Effect] If sent to GY or Extra Deck: Return DD P-Monster Card from Field to Hand
        if ((store.graveyard.includes(selfId) || store.extraDeck.includes(selfId)) && fromLocation) {
            if (store.turnEffectUsage['c014_bounce']) {
                return;
            }

            // Start of candidate check logic (extracted for pre-check)
            const getCandidates = (s: any) => {
                const currentFieldCards = [
                    ...s.monsterZones,
                    ...s.extraMonsterZones,
                    ...s.spellTrapZones,
                    s.fieldZone
                ].filter((id): id is string => id !== null);

                return currentFieldCards.filter(id => {
                    const c = s.cards[id];
                    const isInDataLocation = s.graveyard.includes(id) || s.extraDeck.includes(id) || s.banished.includes(id);
                    return !isInDataLocation && isDDArchetype(c) && c.subType?.includes('PENDULUM');
                });
            };

            const candidatesBeforeQueue = getCandidates(store);
            if (candidatesBeforeQueue.length === 0) return;

            const executeBounce = () => {
                const s = useGameStore.getState();
                // HOPT Double-Check
                if (s.turnEffectUsage['c014_bounce']) return;

                const candidates = getCandidates(s);
                // DEBUG LOG Removed
                // s.addLog(`Debug Surveyor: Found ${candidates.length} candidates.`);
                // candidates.forEach(cid => s.addLog(` - ${s.cards[cid].name} (${cid})`));

                if (candidates.length > 0) {
                    s.startEffectSelection(formatLog('prompt_scale_surveyor_bounce'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                        if (choice === 'yes') {
                            const s2 = useGameStore.getState();
                            s2.startSearch(
                                (c: any) => candidates.includes(c.id),
                                (selectedId: string) => {
                                    const s3 = useGameStore.getState();
                                    s3.addTurnEffectUsage('c014_bounce'); // Consume HOPT
                                    const cardDef = s3.cards[selectedId];
                                    const isExMonster = cardDef.subType?.includes('FUSION') || cardDef.subType?.includes('SYNCHRO') || cardDef.subType?.includes('XYZ') || cardDef.subType?.includes('LINK');

                                    const isFromMonsterZone = s3.monsterZones.includes(selectedId) || s3.extraMonsterZones.includes(selectedId);
                                    if (cardDef.cardId === 'c032' && isFromMonsterZone) {
                                        s3.moveCard(selectedId, 'EXTRA_DECK', 0, undefined, false, false, 'SURVEYOR_BOUNCE', true);
                                        s3.addLog(formatLog('log_scale_surveyor_bounced', { card: getCardName(cardDef, s3.language) }));
                                    } else if (isExMonster) {
                                        s3.moveCard(selectedId, 'EXTRA_DECK', 0, undefined, false, false, 'SURVEYOR_BOUNCE', true);
                                        s3.addLog(formatLog('log_scale_surveyor_bounced', { card: getCardName(cardDef, s3.language) }));
                                    } else {
                                        s3.moveCard(selectedId, 'HAND', 0, undefined, false, false, undefined, true);
                                        s3.addLog(formatLog('log_scale_surveyor_bounced', { card: getCardName(cardDef, s3.language) }));
                                    }
                                },
                                formatLog('prompt_select_card'),
                                candidates
                            );
                        }
                    }, false, selfId);
                }
            };

            // Defer if inside a Link Summon sequence / Material Move or during a Batched effect (Thomas etc.)
            if (store.isLinkSummoningActive || store.isMaterialMove || store.isBatching) {
                useGameStore.setState(prev => ({
                    pendingChain: [...prev.pendingChain, {
                        id: `c014_deferred_${selfId}_${Date.now()}`,
                        label: formatLog('prompt_scale_surveyor_bounce'),
                        execute: executeBounce
                    }]
                }));
            } else {
                executeBounce();
            }
        }
    },
    // DD Necro Slime Logic (c015)
    'c015': (store, selfId, fromLocation) => {
        if (fromLocation) return;
        const currentStore = useGameStore.getState();
        if (currentStore.turnEffectUsage['c015_effect']) return;

        if (currentStore.graveyard.includes(selfId)) {
            const otherDDMonstersInGy = currentStore.graveyard.filter((id: string) => {
                if (id === selfId) return false;
                const c = currentStore.cards[id];
                return c && isDDArchetype(c) && c.type === 'MONSTER';
            });
            if (otherDDMonstersInGy.length === 0) return;

            store.startEffectSelection(formatLog('prompt_necro_slime_fusion'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                const s = useGameStore.getState();
                if (choice === 'yes' && isNegated) { s.addTurnEffectUsage('c015_effect', selfId); return; }
                if (isNegated) return;
                if (choice === 'yes') {
                    // Check usage again inside callback to be safe
                    if (s.turnEffectUsage['c015_effect']) return;

                    const getEffLv = (id: string) => s.cardPropertyModifiers[id]?.level ?? s.cards[id]?.level ?? 0;
                    const selfLv = getEffLv(selfId);
                    const hasLv5Partner = otherDDMonstersInGy.some((id: string) => getEffLv(id) >= 5);
                    const canSummonHighKingGenghis = selfLv >= 5 || hasLv5Partner;

                    const seenCardIds = new Set<string>();
                    const fusionOptions: { label: string; value: string; imageUrl?: string; disabled?: boolean; count?: number }[] = [];
                    s.extraDeck.forEach((id: string) => {
                        const c = s.cards[id];
                        if (!c || !c.subType?.includes('FUSION') || !c.name.includes('DDD') || c.cardId === 'c029' || c.faceUp) return;
                        if (seenCardIds.has(c.cardId)) return;
                        seenCardIds.add(c.cardId);

                        const copyCount = s.extraDeck.filter((eid: string) => s.cards[eid]?.cardId === c.cardId && !s.cards[eid]?.faceUp).length;
                        const isDisabled = c.cardId === 'c019' && !canSummonHighKingGenghis;
                        fusionOptions.push({
                            label: getCardName(c, s.language),
                            value: id,
                            imageUrl: c.imageUrl,
                            disabled: isDisabled,
                            count: copyCount
                        });
                    });

                    if (fusionOptions.length === 0 || fusionOptions.every(o => o.disabled)) {
                        s.addLog(formatLog('log_no_fusion_in_ex'));
                        return;
                    }

                    s.startEffectSelection(formatLog('label_fusion_monster_select'), fusionOptions, (fusionId: string) => {
                        const s2 = useGameStore.getState();
                        s2.startSearch(
                            (c: any) => {
                                const s3 = useGameStore.getState();
                                if (!s3.graveyard.includes(c.id)) return false;
                                if (!isDDArchetype(c)) return false;
                                if (c.type !== 'MONSTER') return false;
                                if (c.id === selfId) return false;
                                // Special rule for High King Genghis (c019)
                                if (s3.cards[fusionId].cardId === 'c019') {
                                    const selfLevel = s3.cardPropertyModifiers[selfId]?.level ?? s3.cards[selfId].level ?? 0;
                                    const matLevel = s3.cardPropertyModifiers[c.id]?.level ?? c.level ?? 0;
                                    return selfLevel >= 5 || matLevel >= 5;
                                }
                                return true;
                            },
                            (matId: string) => {
                                const { moveCard, addLog, cards, addTurnEffectUsage, monsterZones, extraMonsterZones, startZoneSelection } = useGameStore.getState();

                                // 1. Mark usage immediately to prevent race conditions during zone selection
                                addTurnEffectUsage('c015_effect', selfId);

                                // 2. Banish materials
                                useGameStore.setState({ isMaterialMove: true });
                                moveCard(selfId, 'BANISHED', 0, undefined, true);
                                moveCard(matId, 'BANISHED', 0, undefined, true);
                                useGameStore.setState({ isMaterialMove: false });


                                // 3. Select Zone and Move Fusion Card
                                const s4 = useGameStore.getState();
                                const emptyMZ = s4.monsterZones.map((v, i) => v === null ? i : -1).filter(i => i !== -1);
                                const emptyEMZ = s4.extraMonsterZones.map((v, i) => v === null ? i : -1).filter(i => i !== -1);

                                if (emptyMZ.length > 0 || emptyEMZ.length > 0) {
                                    startZoneSelection(formatLog('prompt_select_zone_fusion'),
                                        (t: string, i: number) => {
                                            const s = useGameStore.getState();
                                            if (t === 'MONSTER_ZONE') {
                                                return s.monsterZones[i] === null;
                                            }
                                            if (t === 'EXTRA_MONSTER_ZONE') {
                                                const emzOccupied = s.extraMonsterZones[0] !== null || s.extraMonsterZones[1] !== null;
                                                if (emzOccupied) return false;
                                                return s.extraMonsterZones[i] === null;
                                            }
                                            return false;
                                        },
                                        (t: string, i: number) => {
                                            const s = useGameStore.getState();
                                            const name1 = getCardName(s.cards[selfId], s.language);
                                            const name2 = getCardName(s.cards[matId], s.language);
                                            s.moveCard(fusionId, t as any, i, undefined, false, true, `mats:${name1}＋${name2}`, false);
                                            useGameStore.getState().pushHistory(true);
                                        }

                                    );
                                } else {
                                    addLog(formatLog('log_no_available_zones'));
                                }
                            },
                            formatLog('prompt_select_material'),
                            s2.graveyard
                        );
                    });
                }
            }, false, selfId);
        }
    },
    // DD Vice Typhoon Logic (c039)
    'c039': (store, selfId, fromLocation) => {
        if (fromLocation) return;
        const currentStore = useGameStore.getState();
        if (currentStore.turnEffectUsage['c039_effect']) return;

        if (currentStore.graveyard.includes(selfId)) {
            const hasOtherDD = currentStore.graveyard.some((id: string) => id !== selfId && isDDArchetype(currentStore.cards[id]) && currentStore.cards[id].type === 'MONSTER');
            if (!hasOtherDD) return;

            // Check if there is DDD Flame High King Genghis (c019) in Extra Deck
            const hasTemujin = currentStore.extraDeck.some((id: string) => currentStore.cards[id].cardId === 'c019');
            if (!hasTemujin) return;

            store.startEffectSelection(
                formatLog('prompt_typhoon_fusion'),
                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                (choice: string, isNegated?: boolean) => {
                    const s = useGameStore.getState();
                    if (choice === 'yes' && isNegated) { s.addTurnEffectUsage('c039_effect', selfId); return; }
                    if (isNegated) return;
                    if (choice === 'yes') {
                        if (s.turnEffectUsage['c039_effect']) return;

                        const fusionId = s.extraDeck.find((id: string) => s.cards[id].cardId === 'c019');
                        if (!fusionId) {
                            s.addLog(formatLog('log_no_fusion_in_ex'));
                            return;
                        }

                        s.startSearch(
                            (c: any) => {
                                const s3 = useGameStore.getState();
                                return s3.graveyard.includes(c.id) && isDDArchetype(c) && c.type === 'MONSTER' && c.id !== selfId;
                            },
                            (matId: string) => {
                                const { moveCard, addLog, cards, addTurnEffectUsage, monsterZones, extraMonsterZones, startZoneSelection } = useGameStore.getState();

                                addTurnEffectUsage('c039_effect', selfId);

                                // 1. Banish materials
                                useGameStore.setState({ isMaterialMove: true });
                                moveCard(selfId, 'BANISHED', 0, undefined, true);
                                moveCard(matId, 'BANISHED', 0, undefined, true);
                                useGameStore.setState({ isMaterialMove: false });

                                // 2. Select Zone and Move Fusion Card
                                const s4 = useGameStore.getState();
                                const emptyMZ = s4.monsterZones.map((v, i) => v === null ? i : -1).filter(i => i !== -1);
                                const emptyEMZ = s4.extraMonsterZones.map((v, i) => v === null ? i : -1).filter(i => i !== -1);

                                if (emptyMZ.length > 0 || emptyEMZ.length > 0) {
                                    startZoneSelection(
                                        formatLog('prompt_select_zone_fusion'),
                                        (t: string, i: number) => {
                                            const s = useGameStore.getState();
                                            if (t === 'MONSTER_ZONE') {
                                                return s.monsterZones[i] === null;
                                            }
                                            if (t === 'EXTRA_MONSTER_ZONE') {
                                                const emzOccupied = s.extraMonsterZones[0] !== null || s.extraMonsterZones[1] !== null;
                                                if (emzOccupied) return false;
                                                return s.extraMonsterZones[i] === null;
                                            }
                                            return false;
                                        },
                                        (t: string, i: number) => {
                                            const s = useGameStore.getState();
                                            const name1 = getCardName(s.cards[selfId], s.language);
                                            const name2 = getCardName(s.cards[matId], s.language);
                                            // c039 fusion summon log
                                            s.moveCard(fusionId, t as any, i, undefined, false, true, `mats:${name1}＋${name2}`, true);
                                            s.addLog(formatLog('log_typhoon_fusion', { card: getCardName(s.cards[fusionId], s.language) }) + `（${name1}＋${name2}）`);
                                            useGameStore.getState().pushHistory(true);
                                        }
                                    );
                                } else {
                                    addLog(formatLog('log_no_available_zones'));
                                }
                            },
                            formatLog('prompt_select_material'),
                            s.graveyard
                        );
                    }
                },
                false,
                selfId
            );
        }
    },

    // DD Rebuild (c040) GY activation
    'c040': (store, selfId, fromLocation) => {
        if (fromLocation) return;
        const currentStore = useGameStore.getState();
        if (currentStore.graveyard.includes(selfId)) {
            const banishedDD = currentStore.banished.filter((id: string) => 
                isDDArchetype(currentStore.cards[id]) && currentStore.cards[id].cardId !== 'c040'
            );
            if (banishedDD.length === 0) return;

            store.startEffectSelection(
                currentStore.language === 'ja' ? 'DDリビルドの効果を発動しますか？' : 'Activate the effect of DD Rebuild?',
                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                (choice: string, isNegated?: boolean) => {
                    if (isNegated) return;
                    if (choice === 'yes') {
                        const s = useGameStore.getState();
                        useGameStore.setState({ isMaterialMove: true });
                        s.moveCard(selfId, 'BANISHED', 0, undefined, true, false, undefined, true, true);
                        useGameStore.setState({ isMaterialMove: false });

                        const selectedIds: string[] = [];

                        const selectNextCard = () => {
                            const stateNow = useGameStore.getState();
                            const targetOptions = stateNow.banished.filter((id: string) => 
                                isDDArchetype(stateNow.cards[id]) && 
                                stateNow.cards[id].cardId !== 'c040' && 
                                !selectedIds.includes(id)
                            );

                            const options = targetOptions.map((id: string) => ({
                                label: getCardName(stateNow.cards[id], stateNow.language),
                                value: id,
                                imageUrl: stateNow.cards[id].imageUrl
                            }));

                            if (selectedIds.length > 0) {
                                options.unshift({
                                    label: stateNow.language === 'ja' ? '選択完了' : 'Done Selection',
                                    value: 'DONE',
                                    imageUrl: undefined
                                });
                            }

                            if (options.length === 0 || selectedIds.length >= 3) {
                                resolveReturnToDeck(selectedIds);
                                return;
                            }

                            stateNow.startEffectSelection(
                                stateNow.language === 'ja' 
                                    ? `デッキに戻すカードを選択してください (${selectedIds.length}/3)` 
                                    : `Select card to return to Deck (${selectedIds.length}/3)`,
                                options,
                                (val: string) => {
                                    if (val === 'DONE') {
                                        resolveReturnToDeck(selectedIds);
                                    } else {
                                        selectedIds.push(val);
                                        selectNextCard();
                                    }
                                },
                                false,
                                selfId
                            );
                        };

                        const resolveReturnToDeck = (ids: string[]) => {
                            if (ids.length === 0) return;
                            useGameStore.setState({ isBatching: true });
                            try {
                                const sFinal = useGameStore.getState();
                                const returnedNames: string[] = [];
                                let hasMainDeckCard = false;

                                ids.forEach((id) => {
                                    const card = sFinal.cards[id];
                                    const st = card.subType ? card.subType.toUpperCase() : '';
                                    const isExtra = st.includes('FUSION') || st.includes('SYNCHRO') || st.includes('XYZ') || st.includes('LINK');

                                    returnedNames.push(getCardName(card, sFinal.language));

                                    if (isExtra) {
                                        sFinal.moveCard(id, 'EXTRA_DECK', 0, undefined, true, false, undefined, true, true);
                                    } else {
                                        sFinal.moveCard(id, 'DECK', 0, undefined, true, false, undefined, true, true);
                                        hasMainDeckCard = true;
                                    }
                                });

                                if (hasMainDeckCard) {
                                    sFinal.shuffleDeck();
                                }

                                sFinal.addLog(sFinal.language === 'ja'
                                    ? `${returnedNames.join('＆')}をデッキに戻す（DDリビルド効果）`
                                    : `${returnedNames.join(' & ')} to Deck (DD Rebuild effect)`);
                                useGameStore.setState({ activeEffectCardId: selfId });
                                useGameStore.getState().pushHistory(true);
                            } finally {
                                useGameStore.setState({ isBatching: false });
                                useGameStore.getState().processUiQueue();
                            }
                        };

                        selectNextCard();
                    }
                },
                false,
                selfId
            );
        }
    },

    // Dark Contract with the Witch (c016)
    'c016': (store, selfId, fromLocation) => {
        if (store.spellTrapZones.includes(selfId)) {
            if (fromLocation) return;
            store.startEffectSelection(formatLog('prompt_witch_destroy'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                if (choice === 'yes') {
                    const costCandidates = [...store.hand].filter(id => isDDArchetype(store.cards[id]));
                    if (costCandidates.length === 0) {
                        store.addLog(formatLog('log_error_condition'));
                        return;
                    }
                    store.startSearch(
                        (c: any) => costCandidates.includes(c.id),
                        (costId: string) => {
                            useGameStore.setState({ lastEffectSourceId: selfId, activeEffectCardId: selfId });
                            store.moveCard(costId, 'GRAVEYARD', 0, undefined, false, false, undefined, true, true);
                            store.addTurnEffectUsage('c016', selfId);
                            const fieldCards = [...store.monsterZones, ...store.extraMonsterZones, ...store.spellTrapZones, store.fieldZone].filter((id): id is string => id !== null);
                            if (fieldCards.length > 0) {
                                store.startTargeting((c: any) => fieldCards.includes(c.id), (tid: string) => {
                                    useGameStore.setState({ lastEffectSourceId: selfId, activeEffectCardId: selfId });
                                    store.moveCard(tid, 'GRAVEYARD', 0, undefined, false, false, undefined, true, true);
                                    store.addLog(formatLog('log_destroy', { card: getCardName(store.cards[tid], store.language) }));
                                    useGameStore.getState().pushHistory(true);
                                });
                            }
                        },
                        formatLog('prompt_discard_card'),
                        costCandidates
                    );
                }
            }, false, selfId);
        }
    },

    // Dark Contract with the Gate logic
    'c005': (store, selfId, fromLocation) => {
        if (store.spellTrapZones.includes(selfId)) {
            if (fromLocation) return;
            // Droll & Lock Bird check (no confirmation dialog needed)
            if (useGameStore.getState().drollActive) {
                store.addLog(formatLog('log_droll_blocked'));
                return;
            }
            store.startEffectSelection(formatLog('prompt_gate_search'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (choice === 'yes') {
                    if (isNegated) {
                        store.addTurnEffectUsage('c005', selfId);
                        return;
                    }
                    store.startSearch(
                        (card: any) => card.type === 'MONSTER' && isDDArchetype(card),
                        (selectedId: string) => {
                            const searchedCardName = getCardName(store.cards[selectedId], store.language);
                            store.moveCard(selectedId, 'HAND', undefined, undefined, false, false, undefined, true);
                            store.addLog(formatLog('log_contract_search', { card: searchedCardName }));
                            store.addTurnEffectUsage('c005'); // Maintain original HOPT logic
                            useGameStore.getState().pushHistory(true);
                        },
                        formatLog('prompt_select_dd_ss')
                    );
                }
            }, true, selfId);
        }
    },

    // Dark Contract with the Swamp King (c006)
    'c006': (store, selfId, fromLocation) => {
        if (store.spellTrapZones.includes(selfId)) {
            if (fromLocation) return;

            const getSwampCandidates = (s: GameState, isDD: boolean) => {
                const rawPool = [
                    ...s.hand,
                    ...s.monsterZones.filter((id: string | null): id is string => id !== null && !s.cardFlags[id]?.includes('isHarmoniaPlaced')),
                    ...s.extraMonsterZones.filter((id: string | null): id is string => id !== null && !s.cardFlags[id]?.includes('isHarmoniaPlaced')),
                    ...(isDD ? s.graveyard : [])
                ];
                return rawPool.filter((id: string) => {
                    const c = s.cards[id];
                    return c && isDDArchetype(c) && c.type === 'MONSTER' && !s.cardFlags[id]?.includes('isHarmoniaPlaced');
                });
            };

            const buildFusionOptions = (s: GameState) => {
                const seenCardIds = new Set<string>();
                const opts: { label: string; value: string; imageUrl?: string; disabled?: boolean; count?: number }[] = [];
                s.extraDeck.forEach((id: string) => {
                    const c = s.cards[id];
                    if (!c || !c.subType?.includes('FUSION') || c.cardId === 'c029' || c.faceUp) return;
                    if (seenCardIds.has(c.cardId)) return;
                    seenCardIds.add(c.cardId);

                    const copyCount = s.extraDeck.filter((eid: string) => s.cards[eid]?.cardId === c.cardId && !s.cards[eid]?.faceUp).length;
                    const candidates = getSwampCandidates(s, isDDArchetype(c));
                    const hasEnoughMats = candidates.length >= 2;
                    const hasLv5Mat = candidates.some((cid: string) => (s.cardPropertyModifiers[cid]?.level ?? s.cards[cid]?.level ?? 0) >= 5);
                    const isDisabled = !hasEnoughMats || (c.cardId === 'c019' && !hasLv5Mat);

                    opts.push({
                        label: getCardName(c, s.language),
                        value: id,
                        imageUrl: c.imageUrl,
                        disabled: isDisabled,
                        count: copyCount
                    });
                });
                return opts;
            };

            const initialFusionOptions = buildFusionOptions(store);
            if (initialFusionOptions.length === 0) {
                store.addLog(formatLog('log_no_fusion_in_ex'));
                return;
            }
            if (initialFusionOptions.every(o => o.disabled)) {
                store.addLog(formatLog('log_error_material'));
                return;
            }

            store.startEffectSelection(formatLog('prompt_swamp_king_fusion'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                const s = useGameStore.getState();
                if (choice === 'yes' && isNegated) { s.addTurnEffectUsage('c006'); return; }
                if (isNegated) return;
                if (choice === 'yes') {
                    const fusionOptions = buildFusionOptions(s);
                    if (fusionOptions.length === 0 || fusionOptions.every(o => o.disabled)) {
                        s.addLog(formatLog('log_error_material'));
                        return;
                    }

                    s.startEffectSelection(formatLog('label_fusion_monster_select'), fusionOptions, (fusionId: string) => {
                        const sNow = useGameStore.getState();
                        const fusionCard = sNow.cards[fusionId];
                        if (!fusionCard) return;
                        const isDD = isDDArchetype(fusionCard);
                        const locs = isDD ? ['HAND', 'MONSTER_ZONE', 'GRAVEYARD'] : ['HAND', 'MONSTER_ZONE'];
                        const sourceList = [
                            ...sNow.hand,
                            ...sNow.monsterZones.filter((id: string | null): id is string => id !== null && !sNow.cardFlags[id]?.includes('isHarmoniaPlaced')),
                            ...sNow.extraMonsterZones.filter((id: string | null): id is string => id !== null && !sNow.cardFlags[id]?.includes('isHarmoniaPlaced')),
                            ...(isDD ? sNow.graveyard : [])
                        ];
                        const checkLoc = (id: string) => {
                            const st = useGameStore.getState();
                            if (st.hand.includes(id)) return 'HAND';
                            if (st.monsterZones.includes(id) || st.extraMonsterZones.includes(id)) return 'MONSTER_ZONE';
                            if (st.graveyard.includes(id)) return 'GRAVEYARD';
                            return null;
                        };
                        const matFilter = (c: any) => {
                            const st = useGameStore.getState();
                            return isDDArchetype(c) && c.type === 'MONSTER' && !st.cardFlags[c.id]?.includes('isHarmoniaPlaced');
                        };
                        const isHighKingGenghis = fusionCard.cardId === 'c019';

                        sNow.startSearch(
                            (c: any) => {
                                const loc = checkLoc(c.id);
                                if (!loc || !locs.includes(loc)) return false;
                                if (!matFilter(c)) return false;
                                if (isHighKingGenghis) {
                                    const st = useGameStore.getState();
                                    const cLv = st.cardPropertyModifiers[c.id]?.level ?? c.level ?? 0;
                                    if (cLv >= 5) return true;
                                    // Allow selecting a <5 monster first only if another Level 5+ DD monster exists in the remaining pool
                                    return sourceList.some((otherId: string) => {
                                        if (otherId === c.id) return false;
                                        const otherCard = st.cards[otherId];
                                        if (!otherCard || !matFilter(otherCard)) return false;
                                        const otherLv = st.cardPropertyModifiers[otherId]?.level ?? otherCard.level ?? 0;
                                        return otherLv >= 5;
                                    });
                                }
                                return true;
                            },
                            (mat1: string) => {
                                const remainingSource = sourceList.filter((id: string) => id !== mat1);

                                useGameStore.getState().startSearch(
                                    (c: any) => {
                                        const loc = checkLoc(c.id);
                                        if (!loc || !locs.includes(loc)) return false;
                                        if (!matFilter(c)) return false;

                                        // Requirement check for c019: One material must be Level 5+
                                        if (isHighKingGenghis) {
                                            const st = useGameStore.getState();
                                            const m1Mods = st.cardPropertyModifiers[mat1];
                                            const m2Mods = st.cardPropertyModifiers[c.id];
                                            const m1Lv = m1Mods?.level ?? st.cards[mat1].level ?? 0;
                                            const m2Lv = m2Mods?.level ?? c.level ?? 0;
                                            return m1Lv >= 5 || m2Lv >= 5;
                                        }
                                        return true;
                                    },
                                    (mat2: string) => {
                                        const m1Loc = checkLoc(mat1);
                                        const m2Loc = checkLoc(mat2);

                                        // Material Handling Logic:
                                        // - GY material -> BANISHED
                                        // - Field/Hand material -> GRAVEYARD (moveCard handles P-Rule for Field)
                                        const m1Final = (m1Loc === 'GRAVEYARD') ? 'BANISHED' : 'GRAVEYARD';
                                        const m2Final = (m2Loc === 'GRAVEYARD') ? 'BANISHED' : 'GRAVEYARD';

                                        useGameStore.setState({ isMaterialMove: true });
                                        if (m1Loc) useGameStore.getState().moveCard(mat1, m1Final, 0, m1Loc, true);
                                        if (m2Loc) useGameStore.getState().moveCard(mat2, m2Final, 0, m2Loc, true);
                                        useGameStore.setState({ isMaterialMove: false });

                                        const stAfterMats = useGameStore.getState();
                                        const emptyIndices = stAfterMats.monsterZones.map((v: string | null, i: number) => (v === null || v === mat1 || v === mat2) ? i : -1).filter((i: number) => i !== -1);
                                        if (emptyIndices.length > 0) {
                                            stAfterMats.startZoneSelection(formatLog('prompt_select_zone_fusion'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                                                const sFinal = useGameStore.getState();
                                                const name1 = getCardName(sFinal.cards[mat1], sFinal.language);
                                                const name2 = getCardName(sFinal.cards[mat2], sFinal.language);
                                                sFinal.moveCard(fusionId, 'MONSTER_ZONE', i, undefined, false, true, `mats:${name1}＋${name2}:swamp`);

                                                sFinal.addTurnEffectUsage('c006');
                                                useGameStore.getState().pushHistory(true);
                                            });
                                        }
                                    },
                                    formatLog('prompt_select_material'),
                                    remainingSource
                                );
                            },
                            formatLog('prompt_select_material'),
                            sourceList
                        );
                    });
                }
            }, false, selfId);
        }
    },

    'c028': (store, selfId, fromLocation) => {
        if (fromLocation) return;
        const onField = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);
        if (!onField) return;

        store.startEffectSelection(formatLog('prompt_zeus_extra_p'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
            if (choice === 'yes') {
                useGameStore.setState({ lastEffectSourceId: selfId });
                store.startTargeting(
                    (c: any) => {
                        const s = useGameStore.getState();
                        const isOnField = s.monsterZones.includes(c.id) || s.extraMonsterZones.includes(c.id) ||
                            s.spellTrapZones.includes(c.id) || s.fieldZone === c.id;
                        return isOnField && isDDArchetype(c) && c.id !== selfId;
                    },
                    (targetId: string) => {
                        store.addTurnEffectUsage('c028');
                        const targetCard = store.cards[targetId];
                        const targetName = getCardName(targetCard, store.language);

                        store.moveCard(targetId, 'GRAVEYARD', 0, undefined, false, false, undefined, true);
                        store.incrementPendulumSummonLimit();

                        store.addLog(formatLog('log_zeus_extra_p', { card: targetName }));
                        useGameStore.getState().pushHistory(true);
                    }
                );
            }
        }, false, selfId);
    },

    'c021': (store, selfId, fromLocation) => {
        // [Trigger Effect] If sent to GY: Send DD/Contract from Deck to GY
        // OCG: If this card is sent to the GY: You can send 1 "DD" or "Dark Contract" card from your Deck to the GY, except "DDD Marksman King Tell".
        const wasOnField = fromLocation && ['MONSTER_ZONE', 'EXTRA_MONSTER_ZONE'].includes(fromLocation);
        const state = useGameStore.getState();
        // Trigger if sent to GY from field. Link materials (isMaterialMove) SHOULD trigger here.
        if (store.graveyard.includes(selfId) && wasOnField && fromLocation !== 'MATERIAL') {
            store.startEffectSelection(formatLog('prompt_tell_send_gy'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (choice === 'yes') {
                    const currentStore = useGameStore.getState();
                    currentStore.addTurnEffectUsage('c021_gy'); // Target HOPT registration
                    if (isNegated) return;
                    currentStore.startSearch(
                        (card: any) => isDDArchetype(card) && !card.name.includes('Tell'),
                        (selectedId: any) => {
                            const cs = useGameStore.getState();
                            cs.moveCard(selectedId, 'GRAVEYARD', 0, undefined, true, false, undefined, true);
                            cs.addLog(formatLog('log_tell_mill', { card: getCardName(cs.cards[selectedId], cs.language) }));
                            useGameStore.getState().pushHistory(true);
                        },
                        formatLog('prompt_select_card'),
                        currentStore.deck
                    );
                }
            }, true, selfId);
        }
        // [Manual Effect] Detach is UNLIMITED (Removed Mill - just detach as per User feedback)
        if ((store.isTellBuffActive || store.lp < 8000) && (store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId)) && !fromLocation) {
            if (store.turnEffectUsage[`c021_detach_${selfId}`]) {
                return;
            }
            const materials = store.materials[selfId];
            if (materials && materials.length > 0) {
                store.startEffectSelection(formatLog('prompt_tell_detach'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                    if (choice === 'yes') {
                        store.startEffectSelection(formatLog('prompt_select_material'), materials.map((mid: string) => ({ label: getCardName(store.cards[mid], store.language), value: mid })), (matId: string) => {
                            const currentStore = useGameStore.getState();
                            currentStore.addTurnEffectUsage(`c021_detach_${selfId}`, selfId);
                            const costName = getCardName(currentStore.cards[matId], currentStore.language);
                            currentStore.moveCard(matId, 'GRAVEYARD', 0, 'MATERIAL', false, false, undefined, true);
                            currentStore.addLog(formatLog('log_tell_detach', { amount: '1000', cost: costName }));

                            const latestState = useGameStore.getState();
                            const prevLp = typeof latestState.opponentLp === 'number' ? latestState.opponentLp : 8000;
                            const newLp = Math.max(0, prevLp - 1000);
                            const reachedZero = newLp === 0;

                            useGameStore.setState({
                                opponentLp: newLp,
                                ftkVictory: latestState.ftkModeActive ? reachedZero : false
                            });

                            if (latestState.ftkModeActive && reachedZero && prevLp > 0) {
                                useGameStore.getState().addLog(latestState.language === 'ja' ? '【勝利】相手のLPが0になりました！ワンキル成功です！' : '【Victory】Opponent LP reached 0! FTK successful!');
                            }

                            useGameStore.getState().pushHistory(true);
                            // User feedback: Field effect is ONLY detaching material.
                            // OCG ATK/DEF loss not implemented unless requested.
                        }, false, selfId);
                    }
                }, false, selfId);
            }
        }
    },

    'c022': (store, selfId, fromLocation) => {
        const flags = store.cardFlags[selfId] || [];
        const isFromMaterial = flags.includes('from_material') || fromLocation === 'MATERIAL';
        if (store.graveyard.includes(selfId) && !isFromMaterial) {
            // Droll & Lock Bird check (no confirmation dialog needed)
            if (useGameStore.getState().drollActive) {
                store.addLog(formatLog('log_droll_blocked'));
                return;
            }
            store.startEffectSelection(formatLog('prompt_caesar_add_contract'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated: boolean) => {
                if (choice === 'yes') {
                    store.addTurnEffectUsage('c022_gy');
                    if (isNegated) return;
                    store.startSearch(
                        (card: any) => card.name.includes('Dark Contract') || card.name.includes('契約書'),
                        (selectedId: any) => {
                            const cardName = getCardName(store.cards[selectedId], store.language);
                            store.moveCard(selectedId, 'HAND', undefined, undefined, false, false, undefined, true);
                            store.addLog(formatLog('log_caesar_search', { card: cardName }));
                            useGameStore.getState().pushHistory(true);
                        },
                        formatLog('prompt_contract_search')
                    );
                }
            }, true, selfId);
        }
    },
    'c023': (store, selfId, fromLocation) => {
        // [Trigger Effect] If sent to GY with material: Add Contract
        const inGraveyard = store.graveyard.includes(selfId);
        const inMonsterZone = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);
        const flags = store.cardFlags[selfId] || [];
        const isFromMaterial = flags.includes('from_material') || fromLocation === 'MATERIAL';

        if (inGraveyard && !isFromMaterial) {
            if (store.turnEffectUsage['c023_gy']) return;
            // Droll & Lock Bird check (no confirmation dialog needed)
            if (useGameStore.getState().drollActive) {
                store.addLog(formatLog('log_droll_blocked'));
                return;
            }
            store.startEffectSelection(formatLog('prompt_caesar_add_contract'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated: boolean) => {
                if (choice === 'yes') {
                    store.addTurnEffectUsage('c023_gy');
                    if (isNegated) return;
                    store.startSearch(
                        (card: any) => card.name.includes('Dark Contract') || card.name.includes('契約書'),
                        (selectedId: any) => {
                            const cardName = getCardName(store.cards[selectedId], store.language);
                            store.moveCard(selectedId, 'HAND', undefined, undefined, false, false, undefined, true);
                            store.addLog(formatLog('log_caesar_search', { card: cardName }));
                            useGameStore.getState().pushHistory(true);
                        },
                        formatLog('prompt_contract_search')
                    );
                }
            }, true, selfId);
            return;
        }
        // [Quick Effect] Detach 2 to Negate/Destroy
        if (inMonsterZone && !fromLocation) {
            const materials = store.materials[selfId] || [];
            if (materials.length < 2) {
                store.addLog(formatLog('log_error_condition'));
                return;
            }
            store.startEffectSelection(formatLog('prompt_activate_effect', { name: getCardName(store.cards[selfId], store.language) }), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string, isNegated?: boolean) => {
                if (choice === 'yes') {
                    if (isNegated) return;
                    // Logic: Detach 2
                    // Since specific material selection is tedious for negation,
                    // and usually we detach ANY 2, let's just detach the first 2 or ask.
                    // Let's ask.
                    const selectMat = (count: number, mats: string[]) => {
                        if (count === 0) {
                            store.addLog(formatLog('log_activate_effect', { card: getCardName(store.cards[selfId], store.language) }));
                            return;
                        }
                        store.startEffectSelection(formatLog('prompt_select_material'), mats.map((mid: string) => ({ label: getCardName(store.cards[mid], store.language), value: mid })), (mid: string) => {
                            store.moveCard(mid, 'GRAVEYARD', 0, 'MATERIAL');
                            selectMat(count - 1, mats.filter((m: string) => m !== mid));
                        }, false, selfId);
                    };
                    selectMat(2, materials);
                }
            }, false, selfId);
        }
    },

    // DDD Wise King Solomon Logic
    'c025': (store, selfId, fromLocation) => {
        // Effect 1: Detach 1; Add "DD" card (Ignition)
        if (store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId)) {
            // Manual Activation Only
            if (fromLocation) return;
            const hasMaterials = store.materials[selfId] && store.materials[selfId].length > 0;
            if (hasMaterials) {
                store.startEffectSelection(
                    formatLog('prompt_solomon_search'),
                    [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                    (choice: string, isNegated?: boolean) => {
                        if (choice === 'yes') {
                            const materials = store.materials[selfId];
                            store.startEffectSelection(
                                '取り除く素材を選択してください：',
                                materials.map((mid: string) => ({ label: getCardName(store.cards[mid], store.language), value: mid })),
                                (matId: string) => {
                                    useGameStore.setState({ isBatching: true });
                                    store.moveCard(matId, 'GRAVEYARD', 0, 'MATERIAL', false, false, undefined, true);
                                    store.addTurnEffectUsage('c025');

                                    if (isNegated) {
                                        useGameStore.setState({ isBatching: false });
                                        useGameStore.getState().pushHistory(true);
                                        store.processUiQueue();
                                        return;
                                    }

                                    if (useGameStore.getState().drollActive) {
                                        store.addLog(formatLog('log_droll_blocked'));
                                        useGameStore.setState({ isBatching: false });
                                        useGameStore.getState().pushHistory(true);
                                        store.processUiQueue();
                                        return;
                                    }

                                    store.startSearch(
                                        (card: any) => {
                                            const nameJa = card.nameJa || '';
                                            return nameJa.includes('DD');
                                        },
                                        (selectedId: string) => {
                                            store.moveCard(selectedId, 'HAND', 0, undefined, false, false, undefined, true);
                                            store.addLog(formatLog('log_solomon_search', { card: getCardName(store.cards[selectedId], store.language) }));
                                            useGameStore.setState({ isBatching: false });
                                            useGameStore.getState().pushHistory(true);
                                            store.processUiQueue();
                                        },
                                        formatLog('prompt_select_card'),
                                        store.deck
                                    );
                                }, false, selfId
                            );
                        }
                    }, true, selfId
                );
            }
        }
    },

    // DDD First King Clovis Logic
    'c026': (store, selfId, fromLocation, summonVariant) => {
        // Effect 1: If Synchro Summoned: Target banished "DD". If "Dark Contract" exists, check GY too.
        const isSynchro = fromLocation === 'EXTRA_DECK' || summonVariant?.toLowerCase() === 'synchro' || summonVariant?.toLowerCase()?.startsWith('mats:');
        if ((store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId)) && fromLocation && isSynchro) {
            // Refined check: Specifically look for "Contract" cards on field
            const hasContractOnField = [...store.spellTrapZones, store.fieldZone].some(id => {
                if (!id) return false;
                const c = store.cards[id];
                const nameEng = (c.name || '').toUpperCase();
                const nameJa = c.nameJa || '';
                return nameEng.includes('CONTRACT') || nameJa.includes('契約書');
            });

            const isTargetCandidate = (id: string) => {
                const c = store.cards[id];
                if (!c) return false;
                if (c.type !== 'MONSTER') return false;
                const nameEng = (c.name || '').toUpperCase();
                const nameJa = c.nameJa || '';
                if (nameEng.includes('CONTRACT') || nameJa.includes('契約書')) return false;
                return isDDArchetype(c);
            };

            const candidates = hasContractOnField
                ? [...store.banished, ...store.graveyard].filter(isTargetCandidate)
                : store.banished.filter(isTargetCandidate);

            if (candidates.length === 0) {
                return;
            }

            store.startEffectSelection(
                formatLog('prompt_clovis_ss'),
                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                (choice: string, isNegated?: boolean) => {
                    if (choice === 'yes' && isNegated) { store.addTurnEffectUsage('c026'); return; }
                    if (isNegated) return;
                    if (choice === 'yes') {
                        store.startSearch(
                            (card: any) => candidates.includes(card.id),
                            (targetId: string) => {
                                const s = useGameStore.getState();
                                const emptyIndices = s.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                if (emptyIndices.length > 0) {
                                    s.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                                        const s2 = useGameStore.getState();
                                        const targetName = getCardName(s2.cards[targetId], s2.language);
                                        const sourceName = getCardName(s2.cards[selfId], s2.language);
                                        const fromLoc = s2.graveyard.includes(targetId) ? 'GRAVEYARD' : 'BANISHED';
                                        s2.moveCard(targetId, 'MONSTER_ZONE', i, fromLoc, false, true, undefined, true);
                                        s2.addLog(formatLog('log_clovis_ss', { card: targetName, source: sourceName }));
                                        s2.addTurnEffectUsage('c026');
                                        useGameStore.getState().pushHistory(true);
                                    });
                                }
                                if (emptyIndices.length === 0) {
                                    const s = useGameStore.getState();
                                    s.addLog(formatLog('log_no_available_zones'));
                                    return;
                                }
                            },
                            formatLog('prompt_select_dd_monster'),
                            candidates
                        );
                    }
                }, false, selfId
            );

        }
    },
    'c027': (store, selfId, fromLocation) => {
        // Effect 1: Fusion Summon (Shuffle from Field/Banished to Deck)
        // Manual Trigger in Monster Zone
        if (store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId)) {
            if (fromLocation) return; // Prevent Auto-Trigger on Summon

            if ((store.turnEffectUsage['c027_fusion'] || 0) >= 1) {
                store.addLog(formatLog('log_hopt_used', { card: getCardName(store.cards[selfId], store.language) }));
                return;
            }

            const getAlfredCandidates = (s: GameState) => {
                const rawPool = [
                    ...s.monsterZones.filter((id: string | null): id is string => id !== null && !s.cardFlags[id]?.includes('isHarmoniaPlaced')),
                    ...s.extraMonsterZones.filter((id: string | null): id is string => id !== null && !s.cardFlags[id]?.includes('isHarmoniaPlaced')),
                    ...s.banished
                ];
                return rawPool.filter((id: string) => {
                    const c = s.cards[id];
                    return c && isDDArchetype(c) && c.type === 'MONSTER' && !s.cardFlags[id]?.includes('isHarmoniaPlaced');
                });
            };

            const buildAlfredFusionOptions = (s: GameState) => {
                const candidates = getAlfredCandidates(s);
                const hasEnoughMats = candidates.length >= 2;
                const hasLv5Mat = candidates.some((cid: string) => (s.cardPropertyModifiers[cid]?.level ?? s.cards[cid]?.level ?? 0) >= 5);

                const seenCardIds = new Set<string>();
                const opts: { label: string; value: string; imageUrl?: string; disabled?: boolean; count?: number }[] = [];
                s.extraDeck.forEach((id: string) => {
                    const card = s.cards[id];
                    if (!card || card.type !== 'MONSTER' || !card.subType?.includes('FUSION') || card.cardId === 'c029' || !isDDArchetype(card) || card.faceUp) return;
                    if (seenCardIds.has(card.cardId)) return;
                    seenCardIds.add(card.cardId);

                    const copyCount = s.extraDeck.filter((eid: string) => s.cards[eid]?.cardId === card.cardId && !s.cards[eid]?.faceUp).length;
                    const isDisabled = !hasEnoughMats || (card.cardId === 'c019' && !hasLv5Mat);

                    opts.push({
                        label: getCardName(card, s.language),
                        value: card.id,
                        imageUrl: card.imageUrl,
                        disabled: isDisabled,
                        count: copyCount
                    });
                });
                return opts;
            };

            const initialCandidates = getAlfredCandidates(store);
            if (initialCandidates.length < 2) {
                store.addLog(formatLog('log_error_material'));
                return;
            }
            const initialFusionOptions = buildAlfredFusionOptions(store);
            if (initialFusionOptions.length === 0) {
                store.addLog(formatLog('log_no_fusion_in_ex'));
                return;
            }
            if (initialFusionOptions.every(o => o.disabled)) {
                store.addLog(formatLog('log_error_material'));
                return;
            }

            store.startEffectSelection(
                formatLog('prompt_alfred_fusion'),
                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                (choice: string, isNegated?: boolean) => {
                    const s = useGameStore.getState();
                    if (choice === 'yes' && isNegated) { s.addTurnEffectUsage('c027_fusion', selfId); return; }
                    if (isNegated) return;
                    if (choice === 'yes') {
                        const fusionOptions = buildAlfredFusionOptions(s);
                        if (fusionOptions.length === 0 || fusionOptions.every(o => o.disabled)) {
                            s.addLog(formatLog('log_error_material'));
                            return;
                        }

                        // Select Fusion Monster (no activatorId here so handtraps aren't injected into the fusion monster grid)
                        s.startEffectSelection(
                            formatLog('label_fusion_monster_select'),
                            fusionOptions,
                            (fusionId: string) => {
                                const sNow = useGameStore.getState();
                                const candidates = getAlfredCandidates(sNow);

                                if (candidates.length < 2) {
                                    sNow.addLog(formatLog('log_error_material'));
                                    return;
                                }

                                const fusionCard = sNow.cards[fusionId];
                                if (!fusionCard) return;
                                const isHighKingGenghis = fusionCard.cardId === 'c019';

                                sNow.startSearch(
                                    (card: any) => {
                                        if (!candidates.includes(card.id) || !isDDArchetype(card) || card.type !== 'MONSTER') return false;
                                        const st = useGameStore.getState();
                                        if (st.cardFlags[card.id]?.includes('isHarmoniaPlaced')) return false;
                                        if (isHighKingGenghis) {
                                            const cLv = st.cardPropertyModifiers[card.id]?.level ?? card.level ?? 0;
                                            if (cLv >= 5) return true;
                                            return candidates.some((otherId: string) => {
                                                if (otherId === card.id) return false;
                                                const otherCard = st.cards[otherId];
                                                if (!otherCard || st.cardFlags[otherId]?.includes('isHarmoniaPlaced')) return false;
                                                const otherLv = st.cardPropertyModifiers[otherId]?.level ?? otherCard.level ?? 0;
                                                return otherLv >= 5;
                                            });
                                        }
                                        return true;
                                    },
                                    (mat1Id: string) => {
                                        const remaining = candidates.filter((id: string) => id !== mat1Id);
                                        useGameStore.getState().startSearch(
                                            (card: any) => {
                                                if (!remaining.includes(card.id)) return false;
                                                if (!isDDArchetype(card) || card.type !== 'MONSTER') return false;
                                                const st = useGameStore.getState();
                                                if (st.cardFlags[card.id]?.includes('isHarmoniaPlaced')) return false;
                                                // High King Genghis requirement: One material must be Level 5+
                                                if (isHighKingGenghis) {
                                                    const m1Mods = st.cardPropertyModifiers[mat1Id];
                                                    const m2Mods = st.cardPropertyModifiers[card.id];
                                                    const m1Lv = m1Mods?.level ?? st.cards[mat1Id].level ?? 0;
                                                    const m2Lv = m2Mods?.level ?? card.level ?? 0;
                                                    return m1Lv >= 5 || m2Lv >= 5;
                                                }
                                                return true;
                                            },
                                            (mat2Id: string) => {
                                                const sMats = useGameStore.getState();
                                                const mat1Name = getCardName(sMats.cards[mat1Id], sMats.language);
                                                const mat2Name = getCardName(sMats.cards[mat2Id], sMats.language);
                                                const sourceName = getCardName(sMats.cards[selfId], sMats.language);
                                                const matsString = `mats:${mat1Name}＋${mat2Name}：${sourceName}効果`;
                                                const materialFromEMZ = sMats.extraMonsterZones.includes(mat1Id) || sMats.extraMonsterZones.includes(mat2Id);

                                                // Execute Fusion
                                                [mat1Id, mat2Id].forEach((id: string) => {
                                                    const def = useGameStore.getState().cards[id];
                                                    const isED = def.subType && (def.subType.includes('FUSION') || def.subType.includes('SYNCHRO') || def.subType.includes('XYZ') || def.subType.includes('LINK'));

                                                    useGameStore.getState().moveCard(id, isED ? 'EXTRA_DECK' : 'DECK' as any, 0, undefined, true, false, undefined, true);
                                                });

                                                // Select Zone for Fusion Summon
                                                const freshState = useGameStore.getState();
                                                const emptyMZ = freshState.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                                const emptyEMZ = freshState.extraMonsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);

                                                const validZones: { type: string; index: number }[] = [
                                                    ...emptyMZ.map(i => ({ type: 'MONSTER_ZONE', index: i })),
                                                    ...emptyEMZ.map(i => ({ type: 'EXTRA_MONSTER_ZONE', index: i }))
                                                ];

                                                if (validZones.length === 0) {
                                                    freshState.addLog(formatLog('log_no_available_zones'));
                                                    return;
                                                }

                                                freshState.startZoneSelection(
                                                    formatLog('prompt_select_zone_fusion'),
                                                    (t: string, i: number) => {
                                                        const st = useGameStore.getState();
                                                        if (t === 'MONSTER_ZONE') {
                                                            return st.monsterZones[i] === null;
                                                        }
                                                        if (t === 'EXTRA_MONSTER_ZONE') {
                                                            // EMZ Rule: Can only use EMZ if:
                                                            // 1. Both EMZs are empty, OR
                                                            // 2. A material was on EMZ (freeing it up)
                                                            const emzOccupied = st.extraMonsterZones[0] !== null || st.extraMonsterZones[1] !== null;

                                                            if (emzOccupied && !materialFromEMZ) return false;
                                                            return st.extraMonsterZones[i] === null;
                                                        }
                                                        return false;
                                                    },
                                                    (zoneType: ZoneType, zoneIndex: number) => {
                                                        const sFinal = useGameStore.getState();
                                                        sFinal.moveCard(fusionId, zoneType, zoneIndex, 'EXTRA_DECK', false, true, matsString);
                                                        sFinal.addTurnEffectUsage('c027_fusion', selfId);
                                                        useGameStore.getState().pushHistory(true);
                                                    }
                                                );
                                            },
                                            formatLog('prompt_select_material'),
                                            remaining
                                        );
                                    },
                                    formatLog('prompt_select_material'),
                                    candidates
                                );
                            }
                        );
                    }
                },
                false,
                selfId
            );
        }

        if (store.banished.includes(selfId)) {
            if ((store.turnEffectUsage['c027_banished'] || 0) >= 1) {
                if (!fromLocation) {
                    store.addLog(formatLog('log_hopt_used', { card: getCardName(store.cards[selfId], store.language) }));
                }
                return;
            }

            const preMonsters = [...store.monsterZones, ...store.extraMonsterZones].filter((id: string | null) => id !== null) as string[];
            const preDddCount = preMonsters.filter((id: string) => {
                const c = store.cards[id];
                return c && (c.name.includes('DDD') || !!c.nameJa?.includes('DDD'));
            }).length;
            const preEmptySTZones = store.spellTrapZones.filter((v: string | null) => v === null).length;
            const preCandidates = [...store.graveyard, ...store.banished].filter((id: string) => {
                const c = store.cards[id];
                return c && (c.name.includes('Dark Contract') || !!c.nameJa?.includes('契約書'));
            });

            if (preDddCount === 0 || preEmptySTZones === 0 || preCandidates.length === 0) {
                if (!fromLocation) {
                    store.addLog(formatLog('log_error_condition'));
                }
                return;
            }

            store.startEffectSelection(
                formatLog('prompt_alfred_recover_contract'),
                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                (choice: string, isNegated?: boolean) => {
                    if (isNegated) return;
                    if (choice === 'yes') {
                        const s = useGameStore.getState();
                        const monsters = [...s.monsterZones, ...s.extraMonsterZones].filter((id: string | null) => id !== null) as string[];
                        const dddCount = monsters
                            .filter((id: string) => {
                                const c = s.cards[id];
                                return c && (c.name.includes('DDD') || (c.nameJa && c.nameJa.includes('DDD')));
                            })
                            .length;

                        if (dddCount === 0) {
                            store.addLog(formatLog('log_error_condition'));
                            return;
                        }

                        let finished = false;
                        const finishAlfredEffect = (selectedCards: string[]) => {
                            if (finished) return;
                            finished = true;
                            if (selectedCards.length > 0) {
                                const finalState = useGameStore.getState();
                                const sep = finalState.language === 'ja' ? '、' : ', ';
                                const names = selectedCards.map(id => getCardName(finalState.cards[id], finalState.language)).join(sep);
                                finalState.addLog(formatLog('log_alfred_placed_multiple', { cards: names }));
                                finalState.pushHistory(true);
                            }
                        };

                        const executeSelection = (remainingCount: number, selectedCards: string[]) => {
                            const currentStore = useGameStore.getState();
                            const emptySTZones = currentStore.spellTrapZones.map((v, i) => v === null ? i : -1).filter(i => i !== -1);

                            // 終了条件
                            if (remainingCount <= 0 || emptySTZones.length === 0) {
                                finishAlfredEffect(selectedCards);
                                return;
                            }

                            const candidates = [...currentStore.graveyard, ...currentStore.banished]
                                .filter(id => !selectedCards.includes(id) && (currentStore.cards[id].name.includes('Dark Contract') || currentStore.cards[id].nameJa?.includes('契約書')));

                            if (candidates.length === 0) {
                                finishAlfredEffect(selectedCards);
                                return;
                            }

                            const maxSelectable = Math.min(dddCount, selectedCards.length + Math.min(remainingCount, emptySTZones.length, candidates.length));
                            const stepPrompt = currentStore.language === 'ja'
                                ? `置く「契約書」を選択（${selectedCards.length + 1}/${maxSelectable}枚目）`
                                : `Select "Dark Contract" to place (${selectedCards.length + 1}/${maxSelectable})`;
                            const cancelLabel = selectedCards.length > 0 ? formatLog('ui_done') : undefined;

                            currentStore.startSearch(
                                (c: any) => candidates.includes(c.id),
                                (targetId: string) => {
                                    const stState = useGameStore.getState();
                                    const stZones = stState.spellTrapZones.map((v, i) => v === null ? i : -1).filter(i => i !== -1);

                                    stState.startZoneSelection(
                                        formatLog('prompt_select_zone_for_card', { card: getCardName(stState.cards[targetId], stState.language) }),
                                        (t: string, i: number) => t === 'SPELL_TRAP_ZONE' && stZones.includes(i),
                                        (t: ZoneType, i: number) => {
                                            const finalState = useGameStore.getState();
                                            // ログ出力と履歴保存を抑制して移動（完了時にまとめて記録）
                                            finalState.moveCard(targetId, t, i, undefined, true, false, undefined, true, true);
                                            executeSelection(remainingCount - 1, [...selectedCards, targetId]);
                                        },
                                        () => finishAlfredEffect(selectedCards)
                                    );
                                },
                                stepPrompt,
                                candidates,
                                () => finishAlfredEffect(selectedCards),
                                cancelLabel
                            );
                        };

                        store.addTurnEffectUsage('c027_banished', selfId);
                        executeSelection(dddCount, []);
                    }
                },
                false,
                selfId
            );
        }
    },

    // DDD Abyss King Gilgamesh Logic
    // DDD Abyss King Gilgamesh Logic
    'c017': (store, selfId, fromLocation) => {
        // Effect 1: If Special Summoned: Place 2 "DD" P-Monsters from Deck in P-Zones.
        const p1 = store.spellTrapZones[0];
        const p4 = store.spellTrapZones[4];

        if ((store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId)) && fromLocation) {
            if (p1 === null && p4 === null) {
                store.startEffectSelection(
                    formatLog('prompt_gilgamesh_p_place'),
                    [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                    (choice: string, isNegated?: boolean) => {
                        if (choice === 'yes') {
                            useGameStore.getState().addTurnEffectUsage('c017', selfId);
                            if (isNegated) return;
                            const s1 = useGameStore.getState(); // Fix: Fresh State
                            s1.startSearch(
                                (c: any) => isDDArchetype(c) && (c.subType?.includes('PENDULUM') || false),
                                (id1: string) => {
                                    const s2 = useGameStore.getState(); // Fix: Fresh State each step
                                    const name1 = s2.cards[id1].name;
                                    s2.startSearch(
                                        (c: any) => isDDArchetype(c) && (c.subType?.includes('PENDULUM') || false) && c.name !== name1,
                                        (id2: string) => {
                                            const s3 = useGameStore.getState(); // Fix: Fresh State
                                            s3.moveCard(id1, 'SPELL_TRAP_ZONE', 0, undefined, true, false, undefined, true);
                                            s3.moveCard(id2, 'SPELL_TRAP_ZONE', 4, undefined, true, false, undefined, true);

                                            const nameA = getCardName(s3.cards[id1], s3.language);
                                            const nameB = getCardName(s3.cards[id2], s3.language);

                                            // Lock c030 if placed
                                            const newFlagsState = { ...s3.cardFlags };
                                            let updated = false;
                                            if (s3.cards[id1].cardId === 'c030' || s3.cards[id1].cardId === 'c018' || s3.cards[id1].cardId === 'c029') {
                                                newFlagsState[id1] = [...(newFlagsState[id1] || []), 'c030_locked'];
                                                updated = true;
                                            }
                                            if (s3.cards[id2].cardId === 'c030' || s3.cards[id2].cardId === 'c018' || s3.cards[id2].cardId === 'c029') {
                                                newFlagsState[id2] = [...(newFlagsState[id2] || []), 'c030_locked'];
                                                updated = true;
                                            }
                                            if (updated) useGameStore.setState({ cardFlags: newFlagsState });

                                            s3.changeLP(-1000);
                                            useGameStore.setState({ isTellBuffActive: true });
                                            s3.addLog(formatLog('log_gilgamesh_p_place_damage', { card1: nameA, card2: nameB, amount: '1000' }));
                                            useGameStore.getState().pushHistory(true);

                                            // Trigger Orthros (c011) if in Hand
                                            const orthros = s3.hand.find((id: string) => s3.cards[id].cardId === 'c011');
                                            if (orthros) {
                                                useGameStore.setState(prev => ({ triggerCandidates: [...prev.triggerCandidates, orthros] }));
                                            }
                                        },
                                        formatLog('prompt_select_p_monster_2'),
                                        s2.deck // Fix: Use fresh deck for 2nd search
                                    );
                                },
                                formatLog('prompt_select_p_monster_1'),
                                s1.deck // Fix: Use fresh deck for 1st search
                            );
                        }
                    },
                    false, // Ash Blossom cannot negate Gilgamesh
                    selfId // activatorId
                );
            }
        }
        // DESTROY EFFECT REMOVED PER USER REQUEST
    },

    // DDD Zero Doom Queen Machinex Logic
    'c030': (store, selfId, fromLocation, summonVariant, isUsedAsMaterial) => {
        // [P-Effect]
        if (store.spellTrapZones.includes(selfId)) {
            // Check Lock Flag
            if (store.cardFlags[selfId]?.includes('c030_locked')) {
                return;
            }
            if (!fromLocation) {
                // ... Existing P-Effect Logic (Manual Trigger for now?)
                // Description: [1] Once per turn: During your Main Phase if this card was activated this turn: Place 1 "Dark Contract" Continuous S/T from Deck face-up in your S/T Zone.
                // Sim: Just "Place Contract".
                const usageKey = 'c030_peffect';
                if (store.turnEffectUsage[usageKey]) {
                    store.addLog(formatLog('log_error_condition'));
                    return;
                }
                store.startEffectSelection(formatLog('prompt_zero_machinex_p_place'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                    if (choice === 'yes') {
                        const emptyIndices = store.spellTrapZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                        if (emptyIndices.length === 0) {
                            store.addLog(formatLog('log_no_available_zones'));
                            return;
                        }
                        store.addTurnEffectUsage(usageKey, selfId);
                        store.startSearch(
                            (c: any) => isDDArchetype(c) && (c.subType?.includes('CONTINUOUS') || false),
                            (id: string) => {
                                store.startZoneSelection(formatLog('prompt_select_zone'), (t: string, i: number) => t === 'SPELL_TRAP_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                                    const placedCardName = getCardName(store.cards[id], store.language);
                                    store.moveCard(id, t as any, i, 'DECK', false, true, undefined, true); // Treat as Place/Activate, skip default log
                                    // Set Source ID right before each move to ensure Machinex sees it
                                    useGameStore.setState({ lastEffectSourceId: selfId });
                                    store.addLog(formatLog('log_zero_machinex_set_contract', { card: placedCardName }));
                                    useGameStore.getState().pushHistory(true);
                                });
                            },
                            formatLog('prompt_contract_search'),
                            store.deck
                        );
                    }
                }, false, selfId);
            }
            return;
        }

        // [Monster Effect] If face-up in Extra Deck and DDD/Contract destroyed: SS this card.
        // Also: [2] If destroyed in MZ: Place in P-Zone.
        if (store.graveyard.includes(selfId) || store.extraDeck.includes(selfId)) {
            // EX Deck Trigger (New)
            if (fromLocation === 'TRIGGER' && store.extraDeck.includes(selfId)) {
                store.startEffectSelection(
                    formatLog('prompt_activate_effect', { name: getCardName(store.cards[selfId], store.language) }),
                    [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                    (choice: string, isNegated?: boolean) => {
                        useGameStore.setState(prev => ({ triggerCandidates: prev.triggerCandidates.filter((id: string) => id !== selfId) }));
                        if (choice === 'yes') {
                            if (isNegated) return;
                            const currentStore = useGameStore.getState();

                            const validEMZ = currentStore.extraMonsterZones
                                .map((v, i) => (v === null && currentStore.extraMonsterZones[1 - i] === null) ? i : -1)
                                .filter(i => i !== -1);

                            const validMMZ = currentStore.monsterZones
                                .map((v, i) => (v === null && isZoneLinkedByMonster(currentStore, i)) ? i : -1)
                                .filter(i => i !== -1);

                            if (validEMZ.length === 0 && validMMZ.length === 0) {
                                currentStore.addLog(formatLog('log_no_available_zones'));
                                return;
                            }

                            currentStore.startZoneSelection(
                                formatLog('prompt_select_zone'),
                                (t: string, i: number) => {
                                    if (t === 'EXTRA_MONSTER_ZONE') return validEMZ.includes(i);
                                    if (t === 'MONSTER_ZONE') return validMMZ.includes(i);
                                    return false;
                                },
                                (t: ZoneType, i: number) => {
                                    const s = useGameStore.getState();
                                    s.moveCard(selfId, t, i, 'EXTRA_DECK', false, true, 'SPECIAL_SUMMON_EFFECT');
                                    s.addLog(formatLog('log_activate_effect', { card: getCardName(s.cards[selfId], s.language) }));
                                    s.pushHistory(true);
                                    s.startTargeting(
                                        (card: any) => isDDArchetype(card) && (s.monsterZones.includes(card.id) || s.extraMonsterZones.includes(card.id) || s.spellTrapZones.includes(card.id) || s.fieldZone === card.id),
                                        (targetId: string) => {
                                            const sTarget = useGameStore.getState();
                                            sTarget.moveCard(targetId, 'GRAVEYARD');
                                            sTarget.addLog(formatLog('log_destroy', { card: getCardName(sTarget.cards[targetId], sTarget.language) }));
                                            sTarget.pushHistory(true);
                                        }
                                    );
                                }
                            );
                        }
                    },
                    false,
                    selfId
                );
                return;
            }

            // Destruction Trigger -> Place in P-Zone (Existing)
            // Fix: Check isUsedAsMaterial to prevent Link Material trigger logic
            if ((fromLocation === 'MONSTER_ZONE' || fromLocation === 'EXTRA_MONSTER_ZONE') && !isUsedAsMaterial && !store.isMaterialMove && !store.isLinkSummoningActive) {
                // Ensure we are truly in a terminal zone move, not a nested material move
                if (store.isLinkSummoningActive) return;
                const emptyP: number[] = [];
                if (store.spellTrapZones[0] === null) emptyP.push(0);
                if (store.spellTrapZones[4] === null) emptyP.push(4);

                const usageKey = 'c030_destruction';
                if (emptyP.length > 0 && !store.turnEffectUsage[usageKey]) {
                    store.startEffectSelection(formatLog('prompt_zero_machinex_destruction_p'), [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }], (choice: string) => {
                        if (choice === 'yes') {
                            store.addTurnEffectUsage(usageKey, selfId);
                            store.moveCard(selfId, 'SPELL_TRAP_ZONE', emptyP[0], undefined, false, true, undefined, true);
                            // Set Flag
                            const newFlags = store.cardFlags[selfId] ? [...store.cardFlags[selfId], 'c030_locked'] : ['c030_locked'];
                            useGameStore.setState(prev => ({ cardFlags: { ...prev.cardFlags, [selfId]: newFlags } }));
                            store.addLog(formatLog('log_c030_place_pzone', { card: getCardName(store.cards[selfId], store.language) }));
                        }
                    }, false, selfId);
                }
            }
        }
    },

    // DDDD Dimensional King Arc Crisis Logic (c029)
    'c029': (store, selfId, fromLocation, summonVariant, isUsedAsMaterial) => {
        // [P-Effect] Ignition Effect from P-Zone
        if (store.spellTrapZones.includes(selfId)) {
            if (!fromLocation) {
                const usageKey = 'c029_peffect';
                if (store.turnEffectUsage[usageKey]) {
                    store.addLog(formatLog('log_hopt_used', { card: getCardName(store.cards[selfId], store.language) }));
                    return;
                }

                // Target: 1 "Dark Contract" ("契約書") card on the field
                const contractTargets = [
                    ...store.spellTrapZones.filter((id: string | null): id is string => id !== null),
                    ...(store.fieldZone ? [store.fieldZone] : [])
                ].filter((id: string) => {
                    const card = store.cards[id];
                    if (!card) return false;
                    const name = card.name || '';
                    const nameJa = card.nameJa || '';
                    return name.includes('Dark Contract') || name.includes('契約書') || nameJa.includes('契約書');
                });

                if (contractTargets.length === 0) {
                    store.addLog(formatLog('log_no_targets'));
                    return;
                }

                // Check Whitest (c035) in Extra Deck
                const whitestId = store.extraDeck.find((id: string) => store.cards[id]?.cardId === 'c035');
                if (!whitestId) {
                    store.addLog(formatLog('log_error_condition'));
                    return;
                }

                store.startTargeting(
                    (card: any) => contractTargets.includes(card.id),
                    (targetId: string) => {
                        const sTarget = useGameStore.getState();
                        sTarget.addTurnEffectUsage(usageKey, selfId);

                        // Destroy target contract (skipLog & suppressHistoryPush to unify into final SS log)
                        const targetName = getCardName(sTarget.cards[targetId], sTarget.language);
                        sTarget.moveCard(targetId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true, true);

                        // Special Summon Whitest (c035) from EX Deck
                        const sZone = useGameStore.getState();
                        // EMZ Rule: If an EMZ is already occupied (e.g. by a Link Monster), the other EMZ cannot be used
                        const emzOccupied = sZone.extraMonsterZones[0] !== null || sZone.extraMonsterZones[1] !== null;
                        const validEMZ = emzOccupied
                            ? []
                            : sZone.extraMonsterZones
                                .map((v, i) => v === null ? i : -1)
                                .filter(i => i !== -1);
                        const validMMZ = sZone.monsterZones
                            .map((v, i) => v === null ? i : -1)
                            .filter(i => i !== -1);

                        if (validEMZ.length === 0 && validMMZ.length === 0) {
                            sZone.addLog(formatLog('log_no_available_zones'));
                            return;
                        }

                        sZone.startZoneSelection(
                            formatLog('prompt_select_zone'),
                            (t: string, i: number) => {
                                const s = useGameStore.getState();
                                if (t === 'EXTRA_MONSTER_ZONE') {
                                    const occupied = s.extraMonsterZones[0] !== null || s.extraMonsterZones[1] !== null;
                                    if (occupied) return false;
                                    return s.extraMonsterZones[i] === null;
                                }
                                if (t === 'MONSTER_ZONE') {
                                    return s.monsterZones[i] === null;
                                }
                                return false;
                            },
                            (t: ZoneType, i: number) => {
                                const sSS = useGameStore.getState();
                                sSS.moveCard(whitestId, t, i, 'EXTRA_DECK', false, true, 'SPECIAL_SUMMON_EFFECT', true, true);
                                sSS.addLog(formatLog('log_arc_crisis_peffect_ss', { contract: targetName }));
                                sSS.pushHistory(true);
                            }
                        );
                    }
                );
            }
            return;
        }

        // [Monster Effect] Destruction in Monster Zone -> Handled in moveCard deferred triggers (isArkCrisisDestroyed)
    },

    // DD Lance Soldier Logic
    // DD Lance Soldier Logic (c032)
    'c032': (store, selfId, fromLocation) => {
        // Global Guard: Manual Activation Only (Ignition Effects)
        if (fromLocation) return;

        // Effect 1: Ignition (Monster Zone) - Level Modulation
        if (store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId)) {
            // HOPT Check for level effect
            const levelHoptKey = 'c032_level';
            if (store.turnEffectUsage[levelHoptKey]) {
                store.addLog(formatLog('log_error_condition'));
                // Don't return - allow other interactions
            } else {
                const getContractCount = (s: GameState) => [...s.spellTrapZones, s.fieldZone, ...s.graveyard]
                    .filter(id => {
                        if (!id) return false;
                        if (s.cardFlags[id]?.includes('isHarmoniaPlaced')) return false;
                        const c = s.cards[id];
                        return c && (c.name?.includes('Dark Contract') || c.name?.includes('契約書') || c.nameJa?.includes('契約書'));
                    })
                    .length;

                // Count Dark Contract cards on Field and GY only
                const initialContractCount = getContractCount(store);

                if (initialContractCount === 0) {
                    store.addLog(formatLog('log_error_condition'));
                } else {
                    store.startEffectSelection(
                        formatLog('prompt_lance_soldier_level'),
                        [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                        (choice: string, isNegated?: boolean) => {
                            if (choice === 'yes') {
                                const currentStore = useGameStore.getState();
                                currentStore.addTurnEffectUsage(levelHoptKey, selfId);
                                if (isNegated) return;

                                currentStore.startTargeting(
                                    // Explicitly check Monster Zones using latest state to allow targeting any face-up DD monster with a Level
                                    (c: any) => {
                                        const s = useGameStore.getState();
                                        const isOnMonsterField = s.monsterZones.includes(c.id) || s.extraMonsterZones.includes(c.id);
                                        const isHarmonia = s.cardFlags[c.id]?.includes('isHarmoniaPlaced');
                                        return isOnMonsterField && !isHarmonia && isDDArchetype(c) && c.type === 'MONSTER' && !c.subType?.includes('XYZ') && !c.subType?.includes('LINK');
                                    },
                                    (targetId: string) => {
                                        const s = useGameStore.getState();
                                        const activeContractCount = Math.max(1, getContractCount(s));
                                        const options = Array.from({ length: activeContractCount }, (_, i: number) => ({ label: `+${i + 1}`, value: String(i + 1) }));
                                        s.startEffectSelection(formatLog('prompt_lance_level_select', { max: String(activeContractCount) }), options, (val: string) => {
                                            const latestStore = useGameStore.getState();
                                            const amount = parseInt(val, 10);
                                            if (isNaN(amount)) return;
                                            latestStore.modifyCardProperty(targetId, 'level', amount, 'add');
                                            latestStore.addLog(formatLog('log_lance_soldier_level_up', { card: getCardName(latestStore.cards[targetId], latestStore.language), amount: amount.toString() }));
                                            useGameStore.getState().pushHistory(true);
                                        });
                                    }
                                );
                            }
                        }, false, selfId
                    );
                }
            }
        }

        // Effect 2: Ignition (GY) - SS Self
        if (store.graveyard.includes(selfId)) {
            // HOPT Check for GY SS effect
            const gyHoptKey = 'c032_gy_ss';
            if (store.turnEffectUsage[gyHoptKey]) {
                store.addLog(formatLog('log_effect_already_used', { card: getCardName(store.cards[selfId], store.language) }));
                return;
            }

            const hasContract = [...store.spellTrapZones, store.fieldZone].some(id => id && isDDArchetype(store.cards[id]));
            if (!hasContract) return;

            store.startEffectSelection(
                formatLog('prompt_lance_gy'),
                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                (choice: string) => {
                    if (choice === 'yes') {
                        store.addTurnEffectUsage(gyHoptKey);
                        store.startTargeting(
                            // Lance Soldier: Strictly target "Dark Contract" cards only (not all DD cards)
                            (card: any) => (store.spellTrapZones.includes(card.id) || store.fieldZone === card.id) && (card.name.includes('Dark Contract') || card.name.includes('契約書')),
                            (targetId: string) => {
                                // Use batching to ensure Lance Soldier SS happens before Zero Machinex trigger popped by moveCard
                                useGameStore.setState({ isBatching: true });
                                useGameStore.setState({ lastEffectSourceId: selfId });
                                const sourceName = getCardName(store.cards[selfId], store.language);
                                const targetName = getCardName(store.cards[targetId], store.language);

                                store.moveCard(targetId, 'GRAVEYARD', 0, undefined, false, false, undefined, true); // skipLog: true

                                const currentStore = useGameStore.getState();
                                const emptyIndices = currentStore.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                if (emptyIndices.length > 0) {
                                    store.startZoneSelection(
                                        formatLog('prompt_select_zone_ss'),
                                        (type: string, index: number) => type === 'MONSTER_ZONE' && emptyIndices.includes(index),
                                        (type: ZoneType, index: number) => {
                                            useGameStore.getState().moveCard(selfId, type, index, 'GRAVEYARD', false, true, undefined, true); // skipLog: true
                                            if (store.setCardFlag) {
                                                store.setCardFlag(selfId, 'BANISH_ON_LEAVE');
                                            }
                                            // Add unified log after move
                                            store.addLog(formatLog('log_lance_ss_destroy', {
                                                card: sourceName,
                                                source: sourceName,
                                                target: targetName
                                            }));
                                            useGameStore.setState({ isBatching: false });
                                            useGameStore.getState().pushHistory(true);
                                            useGameStore.getState().processPendingEffects();
                                            useGameStore.getState().processUiQueue();
                                        }
                                    );
                                } else {
                                    store.addLog(formatLog('log_error_condition'));
                                    useGameStore.setState({ isBatching: false });
                                    useGameStore.getState().pushHistory(true);
                                    useGameStore.getState().processUiQueue();
                                }
                            }
                        );
                    }
                }, false, selfId
            );
        }
    },

    // DD Defense Soldier Logic (c033)
    'c033': (store, selfId, fromLocation) => {
        // Global Guard: Manual Activation Only
        if (fromLocation) return;

        const inMonsterZone = store.monsterZones.includes(selfId) || store.extraMonsterZones.includes(selfId);
        const inGraveyard = store.graveyard.includes(selfId);

        if (!inMonsterZone && !inGraveyard) return; // Must be on Field or GY

        const options: { label: string, value: string }[] = [];

        // Effect 1: SS from P-Zone (Field)
        if (inMonsterZone && !store.turnEffectUsage['c033_p_ss']) {
            options.push({ label: formatLog('label_ss_pzone'), value: 'ss_p' });
        }

        // Effect 2: GY Search (GY)
        if (inGraveyard && !store.turnEffectUsage['c033_gy_search']) {
            options.push({ label: formatLog('label_gy_add_p'), value: 'gy_search' });
        }

        if (options.length === 0) {
            // Provide feedback if attempts are made but usages block
            if (inMonsterZone || inGraveyard) {
                store.addLog(formatLog('log_effect_already_used', { card: getCardName(store.cards[selfId], store.language) }));
            }
            return;
        }

        store.startEffectSelection(formatLog('prompt_defense_soldier_activate'), [
            ...options,
            { label: formatLog('ui_cancel'), value: 'no' }
        ], (choice: string) => {
            if (choice === 'ss_p') {
                if (!store.monsterZones.includes(selfId) && !store.extraMonsterZones.includes(selfId)) {
                    store.addLog(formatLog('log_error_condition'));
                    return;
                }
                store.startTargeting(
                    (card: any) => {
                        const idx = store.spellTrapZones.indexOf(card.id);
                        return idx !== -1 && (idx === 0 || idx === 4) && isDDArchetype(card) && (card.subType?.includes('PENDULUM') || false);
                    },
                    (targetId: string) => {
                        const emptyIndices = store.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                        if (emptyIndices.length > 0) {
                            store.startZoneSelection(formatLog('prompt_select_zone_p'), (t: string, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: string, i: number) => {
                                const cardName = getCardName(store.cards[targetId], store.language);
                                store.moveCard(targetId, 'MONSTER_ZONE', i, undefined, false, true, undefined, true, true);
                                store.addLog(formatLog('log_defense_soldier_ss_pzone', { card: cardName }));
                                store.addTurnEffectUsage('c033_p_ss', selfId);
                                useGameStore.getState().pushHistory(true);
                            });
                        } else {
                            store.addLog(formatLog('log_error_condition'));
                        }
                    }
                );
            } else if (choice === 'gy_search') {
                if (!store.graveyard.includes(selfId)) {
                    store.addLog(formatLog('log_error_condition'));
                    return;
                }

                // Filter: DD P-Monster in GY or face-up ED (Except Machinex, Ark Crisis, and self)
                const isDDP = (c: Card) => isDDArchetype(c) && c.subType?.includes('PENDULUM') && c.cardId !== 'c018' && c.cardId !== 'c029';

                const s = useGameStore.getState();

                const extraP = s.extraDeck.filter(id => {
                    const c = s.cards[id];
                    const isEDType = c.subType?.includes('FUSION') || c.subType?.includes('SYNCHRO') || c.subType?.includes('XYZ') || c.subType?.includes('LINK');
                    return !isEDType && isDDP(c);
                });

                const graveP = s.graveyard.filter(id => id !== selfId && isDDP(s.cards[id]));
                const uniqueTargets = Array.from(new Set([...extraP, ...graveP])); // Deduplicate to be safe

                if (uniqueTargets.length === 0) {
                    store.addLog(formatLog('log_defense_soldier_no_targets'));
                    return;
                }

                store.startSearch(
                    (c: any) => uniqueTargets.includes(c.id),
                    (sid: string) => {
                        useGameStore.setState({ isMaterialMove: true });
                        store.moveCard(selfId, 'BANISHED', 0, undefined, true, false, undefined, true, true);
                        useGameStore.setState({ isMaterialMove: false });

                        const cardName = getCardName(store.cards[sid], store.language);
                        store.moveCard(sid, 'HAND', undefined, undefined, false, false, undefined, true, true);
                        store.addLog(formatLog('log_defense_soldier_recovery', { card: cardName }));
                        store.addTurnEffectUsage('c033_gy_search', selfId);
                        useGameStore.getState().pushHistory(true);
                    },
                    formatLog('prompt_select_dd_p'),
                    uniqueTargets // Pass PRE-FILTERED list to SearchModal source to avoid searching whole deck
                );
            }
        }, false, selfId);
    },

    // Dark Contract with the Zero King (c034)
    'c034': (store, selfId, fromLocation) => {
        // [1] Target 1 other "DD" card; destroy it, SS "DD" from Deck.
        const inHand = store.hand.includes(selfId);
        const inSTZone = store.spellTrapZones.includes(selfId);

        if (inHand || inSTZone) {
            if (fromLocation) return; // Manual Only

            // Check for Valid Targets (Other "DD" cards on field)
            const fieldTargets = [...store.monsterZones, ...store.spellTrapZones, ...store.extraMonsterZones, store.fieldZone]
                .filter(id => {
                    if (!id || id === selfId) return false;
                    const card = store.cards[id];
                    const isDD = isDDArchetype(card);
                    const isContract = card.name.includes('Dark Contract') || card.nameJa?.includes('契約書');
                    return isDD && !isContract;
                });

            if (fieldTargets.length === 0) {
                store.addLog(formatLog('log_error_condition'));
                return;
            }

            store.startEffectSelection(
                formatLog('prompt_zero_king_contract'),
                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                (choice: string, isNegated?: boolean) => {
                    if (choice === 'yes' && isNegated) { return; }
                    if (isNegated) return;
                    if (choice === 'yes') {
                        useGameStore.getState().addTurnEffectUsage('c034', selfId);

                        // Handle activating from hand
                        if (inHand) {
                            const emptyST = store.spellTrapZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                            if (emptyST.length > 0) {
                                store.moveCard(selfId, 'SPELL_TRAP_ZONE', emptyST[0], 'HAND');
                                useGameStore.getState().pushHistory(true);
                            } else {
                                store.addLog(formatLog('log_no_available_zones'));
                                return;
                            }
                        }

                        // Select Target to destroy
                        store.startTargeting(
                            (c: Card) => fieldTargets.includes(c.id),
                            (tid: string) => {
                                if (isNegated) return; // Negation prevents both destruction and SS

                                useGameStore.setState({ isBatching: true });
                                useGameStore.setState({ lastEffectSourceId: selfId });
                                const targetCardName = getCardName(store.cards[tid], store.language);
                                store.moveCard(tid, 'GRAVEYARD', 0, undefined, false, false, undefined, true);

                                // SS from Deck
                                store.startSearch(
                                    (c: Card) => isDDArchetype(c) && c.type === 'MONSTER',
                                    (sid: string) => {
                                        const currentStore = useGameStore.getState();
                                        const emptyIndices = currentStore.monsterZones.map((v: string | null, i: number) => v === null ? i : -1).filter((i: number) => i !== -1);
                                        if (emptyIndices.length > 0) {
                                            store.startZoneSelection(formatLog('prompt_select_zone'), (t: ZoneType, i: number) => t === 'MONSTER_ZONE' && emptyIndices.includes(i), (t: ZoneType, i: number) => {
                                                const ssCardName = getCardName(currentStore.cards[sid], currentStore.language);
                                                store.moveCard(sid, 'MONSTER_ZONE', i, 'DECK', false, true, undefined, true);
                                                store.addLog(formatLog('log_c034_destroy_and_ss', { cardA: targetCardName, cardB: ssCardName }));
                                                useGameStore.setState({ isBatching: false });
                                                useGameStore.getState().pushHistory(true);
                                                useGameStore.getState().processPendingEffects();
                                                useGameStore.getState().processUiQueue();
                                            });
                                        } else {
                                            useGameStore.setState({ isBatching: false });
                                            useGameStore.getState().pushHistory(true);
                                            useGameStore.getState().processPendingEffects();
                                            useGameStore.getState().processUiQueue();
                                        }
                                    },
                                    formatLog('prompt_select_dd_ss'),
                                    store.deck
                                );
                            }
                        );
                    }
                }, true, selfId
            );
        }
    },



    // Deus Machinex Reaction
    'c030_reaction': (store, extraDeckId) => {
        const execute = () => {
            const s = useGameStore.getState();
            const usageKey = 'c030_ss_reaction';
            if (s.turnEffectUsage[usageKey]) return;

            const { startEffectSelection, startZoneSelection, moveCard, addLog, extraDeck } = s;
            if (!extraDeck.includes(extraDeckId)) return;

            const validEMZ = s.extraMonsterZones
                .map((v, i) => (v === null && s.extraMonsterZones[1 - i] === null) ? i : -1)
                .filter(i => i !== -1);

            const validMMZ = s.monsterZones
                .map((v, i) => (v === null && isZoneLinkedByMonster(s, i)) ? i : -1)
                .filter(i => i !== -1);

            if (validEMZ.length === 0 && validMMZ.length === 0) return;

            startEffectSelection(
                formatLog('prompt_zero_machinex_ss'),
                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                (choice: string, isNegated?: boolean) => {
                    if (choice === 'yes' && isNegated) { useGameStore.getState().addTurnEffectUsage(usageKey); return; }
                    if (isNegated) return;
                    if (choice === 'yes') {
                        useGameStore.getState().addTurnEffectUsage(usageKey);
                        startZoneSelection(
                            formatLog('prompt_select_zone_machinex'),
                            (type: string, index: number) => {
                                if (type === 'EXTRA_MONSTER_ZONE') return validEMZ.includes(index);
                                if (type === 'MONSTER_ZONE') return validMMZ.includes(index);
                                return false;
                            },
                            (type: string, index: number) => {
                                const cardName = getCardName(s.cards[extraDeckId], s.language);
                                // Skip individual SS log
                                moveCard(extraDeckId, type as any, index, undefined, false, true, undefined, true, true);
                                
                                useGameStore.getState().startEffectSelection(
                                    formatLog('prompt_destroy_card'),
                                    [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                                    (dChoiceValue: string) => {
                                        if (dChoiceValue === 'yes') {
                                            useGameStore.getState().startTargeting(
                                                (targetCard: any) => {
                                                    const ss = useGameStore.getState();
                                                    return ss.monsterZones.includes(targetCard.id) ||
                                                        ss.spellTrapZones.includes(targetCard.id) ||
                                                        ss.fieldZone === targetCard.id ||
                                                        ss.extraMonsterZones.includes(targetCard.id);
                                                },
                                                (targetCardId: string) => {
                                                    useGameStore.setState({ lastEffectSourceId: extraDeckId });
                                                    const targetName = getCardName(s.cards[targetCardId], s.language);
                                                    
                                                    // Combined Log
                                                    if (targetCardId === extraDeckId) {
                                                        addLog(formatLog('log_c030_ss_self_destruct', { card: cardName }));
                                                    } else {
                                                        addLog(formatLog('log_c030_ss_destroy', { card: cardName, target: targetName }));
                                                    }

                                                    // Move card with skipLog = true to avoid redundant "Destroyed" log
                                                    moveCard(targetCardId, 'GRAVEYARD', undefined, undefined, false, false, undefined, true);
                                                    useGameStore.getState().pushHistory(true);
                                                }
                                            );
                                        } else {
                                            // No destruction, just SS log
                                            addLog(formatLog('log_c030_ss', { card: cardName }));
                                            useGameStore.getState().pushHistory(true);
                                        }
                                    }, false, extraDeckId
                                );
                            }
                        );
                    }
                }, false, extraDeckId
            );
        };
        useGameStore.setState(prev => ({ modalQueue: [...prev.modalQueue, execute] }));
    },
};

// Placeholder for card database lookup
interface CardDatabase {
    [cardId: string]: Omit<Card, 'id'>;
}

interface GameStore extends GameState {
    cards: { [id: string]: Card }; // All card instances by ID
    isDragging: boolean;
    activeDragId: string | null;

    // Search State
    // isSearching: boolean; // Replaced by searchState.isOpen
    // searchFilter: ((card: Card) => boolean) | null; // Replaced by searchState.filter
    // onSearchSelect: ((cardId: string) => void) | null; // Replaced by searchState.onSelect
    // searchPrompt?: string; // Replaced by searchState.prompt
    // searchSource?: string[]; // Replaced by searchState.source
    searchState: {
        isOpen: boolean;
        filter: ((card: Card) => boolean) | null;
        onSelect: ((cardId: string) => void) | null;
        onCancel?: (() => void) | null;
        cancelLabel?: string;
        prompt?: string;
        source?: string[];
    };

    // Effect Selection State
    // isChoosingEffect: boolean; // Replaced by effectSelectionState.isOpen
    // effectPrompt: string; // Replaced by effectSelectionState.title
    // effectOptions: { label: string; value: string }[]; // Replaced by effectSelectionState.options
    // onEffectChoice: ((value: string) => void) | null; // Replaced by effectSelectionState.onSelect
    effectSelectionState: {
        isOpen: boolean;
        title: string;
        options: { label: string; value: string; imageUrl?: string; disabled?: boolean; count?: number }[];
        onSelect: ((value: string) => void) | null;
        onCancel?: (() => void) | null;
    };

    // Targeting State
    // isTargeting: boolean; // Replaced by targetingState.isOpen
    // targetFilter: ((card: Card) => boolean) | null; // Replaced by targetingState.filter
    // onTargetSelect: ((cardId: string) => void) | null; // Replaced by targetingState.onSelect
    targetingState: {
        isOpen: boolean;
        filter: ((card: Card) => boolean) | null;
        onSelect: ((cardId: string) => void) | null;
        mode: 'normal' | 'red';
    };

    // Zone Selection State
    // isSelectingZone: boolean; // Replaced by zoneSelectionState.isOpen
    // zoneSelectionPrompt: string; // Replaced by zoneSelectionState.title
    // zoneSelectionFilter: ((type: ZoneType, index: number) => boolean) | null; // Replaced by zoneSelectionState.filter
    // onZoneSelect: ((type: ZoneType, index: number) => void) | null; // Replaced by zoneSelectionState.onSelect
    zoneSelectionState: {
        isOpen: boolean;
        title: string;
        filter: ((type: ZoneType, index: number) => boolean) | null;
        onSelect: ((type: ZoneType, index: number) => void) | null;
        onCancel?: (() => void) | null;
    };

    targetingMode: 'normal' | 'red';
    selectedCards: string[]; // Cards explicitly selected (e.g. materials)
    addSelectedCard: (id: string) => void;
    clearSelectedCards: () => void;

    // History Actions
    pushHistory: (force?: boolean) => void;
    undo: () => void;

    // Actions
    initializeGame: (cardDefs: CardDatabase, deckList: string[]) => void;
    // Move Card Generic Action
    moveCard: (cardId: string, toZone: ZoneType, toIndex?: number, fromLocation?: string, suppressTrigger?: boolean, isSpecialSummon?: boolean, summonVariant?: string, skipLog?: boolean, suppressHistoryPush?: boolean) => void;
    changeLP: (amount: number) => void;
    addLog: (message: string) => void;
    setDragState: (isDragging: boolean, id: string | null) => void;
    startSearch: (filter: (card: Card) => boolean, onSelect: (cardId: string) => void, prompt?: string, sourceList?: string[], onCancel?: () => void, cancelLabel?: string) => void;
    resolveSearch: (cardId: string) => void;
    cancelSearch: () => void;
    cancelTargeting: () => void;
    cancelZoneSelection: () => void;
    cancelEffectSelection: () => void;
    drawCard: (skipLog?: boolean) => void;
    setDeck: (newDeck: string[]) => void;
    shuffleDeck: () => void;
    sortDeck: () => void;
    activateEffect: (cardId: string) => void;
    // Synchro Summon Actions
    startSynchroSummon: (extraDeckCardId: string) => void;
    resolveSynchroSummon: (tunerId: string, nonTunerIds: string[], synchroCardId: string, toZoneType: ZoneType, toZoneIndex: number) => void;
    startXyzSummon: (extraDeckCardId: string) => void;
    resolveXyzSummon: (xyzCardId: string, materialIds: string[], toZoneType: ZoneType, toZoneIndex: number) => void;
    resolveLinkSummon: (linkCardId: string, materialIds: string[], toZoneType: ZoneType, toZoneIndex: number) => void;
    
    startEffectSelection: (prompt: string, options: { label: string, value: string, disabled?: boolean, imageUrl?: string, count?: number }[], onChoice: (val: string, isNegated?: boolean) => void, canAshBlossom?: boolean, activatorId?: string, onCancel?: () => void) => void;
    resolveEffectSelection: (val: string) => void;

    startTargeting: (filter: (card: Card) => boolean, onSelect: (cardId: string) => void, mode?: 'normal' | 'red') => void;
    resolveTarget: (cardId: string) => void;
    resolveTrigger: (cardId: string) => void;

    startZoneSelection: (prompt: string, filter: (type: ZoneType, index: number) => boolean, onSelect: (type: ZoneType, index: number) => void, onCancel?: () => void) => void;
    resolveZoneSelection: (type: ZoneType, index: number) => void;

    // New features
    setBackgroundColor: (color: string) => void;
    setFieldColor: (color: string) => void;
    showPendulumCutIn: boolean;
    replaySpeed: number;
    setReplaySpeed: (speed: number) => void;
    cycleReplaySpeed: () => void;
    logOrder: 'newest' | 'oldest';
    toggleLogOrder: () => void;
    showZoneInLog: boolean;
    toggleShowZoneInLog: () => void;
    fieldColor: string;

    setCardFlag: (cardId: string, flag: string) => void;
    cardFlags: { [cardId: string]: string[] }; // Flags for individual card instances
    triggerCandidates: string[]; // List of card IDs that have pending optional triggers

    // Pendulum Summon State & Actions
    pendulumSummonCount: number;
    pendulumSummonLimit: number;
    incrementPendulumSummonLimit: () => void;
    // Card Property Modifiers
    cardPropertyModifiers: { [cardId: string]: { level?: number, rank?: number, attack?: number, defense?: number, scale?: number, isNegated?: boolean } };
    modifyCardProperty: (cardId: string, property: 'level' | 'rank' | 'attack' | 'defense' | 'scale', value: number, operation: 'set' | 'add') => void;

    isPendulumSummoning: boolean;
    pendulumCandidates: string[]; // IDs available to summon
    startPendulumSummon: () => void;
    addCardCopy: (targetId: string) => void;
    removeCardCopy: (targetId: string) => void;
    addExtraDeckCopy: (cardId: string) => void;
    removeExtraDeckCopy: (cardId: string) => void;
    setSelectedDeckCardId: (id: string | null) => void;
    resetGame: () => void;
    resetTurn: () => void;

    cancelPendulumSummon: () => void;
    resolvePendulumSelection: (selectedIds: string[]) => void;
    turnEffectUsage: { [key: string]: number };
    addTurnEffectUsage: (usageKey: string, highlightCardId?: string) => void;

    // --- Chain & UI Queue System ---
    modalQueue: Array<() => void>; // Functions to execute when UI is free
    pendingChain: Array<{ id: string, label: string, execute: () => void }>; // Triggered effects waiting for order selection
    pendingEffects: Array<() => void>;
    isBatching: boolean; // If true, triggers are captured into pendingChain instead of executing
    processPendingEffects: () => void;
    processUiQueue: () => void;
    isLinkSummoningActive: boolean;
    isMaterialMove: boolean;
    isTellBuffActive: boolean;
    isEffectActivated: boolean;
    initialExtraDeckCardIds: string[]; // Card IDs (not instance IDs) from initial Extra Deck
    jumpToLog: (logIndex: number) => void;
    returnFromJump: () => void; // Return to state before jump
    jumpHistory: Partial<GameState>[]; // Stack of states before jumps
    isReplaying: boolean;
    replayAnimations: import('@/components/ReplayCardAnimationOverlay').ReplayCardMove[] | null;
    replayAnimDuration: number; // ms, derived from replaySpeed
    activeEffectCardId: string | null;
    setActiveEffectCard: (cardId: string | null) => void;
    activeReplayCardId: string | null;
    activeReplayInstanceId: string | null;
    activeReplayZone: { type: ZoneType, index: number } | null;
    activeReplayEffectType: 'activation' | 'negated' | null;
    replay: (startIndex?: number, skipSnapshot?: boolean) => Promise<void>;
    stopReplay: () => void;
    originalZoneOrder: string[] | null; // For GY/Banished display reset
    isHistoryBatching: boolean;
    currentStepIndex: number; // Added for replay functionality
    historySource?: any[];
    replayOriginalLogs?: string[] | null;
    language: 'en' | 'ja';
    toggleLanguage: () => void;
    setLanguage: (lang: 'en' | 'ja') => void;
    dialogSize: 'small' | 'medium' | 'large';
    setDialogSize: (size: 'small' | 'medium' | 'large') => void;

    // Setters for new features
    setUseGradient: (use: boolean) => void;
    loadArchive: (archive: any) => void;
    ashBlossomSimulationEnabled: boolean;
    setAshBlossomSimulationEnabled: (enabled: boolean) => void;
    drollSimulationEnabled: boolean;
    setDrollSimulationEnabled: (enabled: boolean) => void;
    harmoniaSimulationEnabled: boolean;
    setHarmoniaSimulationEnabled: (enabled: boolean) => void;
    infiniteImpermanenceSimulationEnabled: boolean;
    setInfiniteImpermanenceSimulationEnabled: (enabled: boolean) => void;
    showInfiniteImpermanenceCutIn: boolean;
    activateNibiru: () => void;
    setNibiruSimulationEnabled: (enabled: boolean) => void;
    setImpulseSimulationEnabled: (enabled: boolean) => void;
    resetSummonCount: () => void;
    zeusNegationUsed: boolean;
    beyondLockActive: boolean;
    ftkModeActive: boolean;
    opponentLp: number;
    ftkVictory: boolean;
    setFtkModeActive: (active: boolean) => void;
}


export const useGameStore = create<GameStore>((set, get) => ({
    // Initial State
    deck: [],
    hand: [],
    graveyard: [],
    banished: [],
    extraDeck: [],
    monsterZones: [null, null, null, null, null],
    spellTrapZones: [null, null, null, null, null],
    fieldZone: null,
    extraMonsterZones: [null, null],
    lp: 8000,
    normalSummonUsed: false,
    materials: {},
    backgroundColor: '#FFFFFF', // Default White
    fieldColor: 'rgb(80, 80, 80)', // Default R80 G80 B80
    useGradient: false, // Default No Gradient
    showPendulumCutIn: false,
    nibiruSimulationEnabled: false,
    nibiruUsed: false,
    summonCount: 0,
    showNibiruCutIn: false,
    ftkModeActive: false,
    opponentLp: 8000,
    ftkVictory: false,
    dialogSize: 'medium',

    // Simulation & Handtraps
    ashBlossomUsed: false,
    ashBlossomSimulationEnabled: false,
    showAshBlossomCutIn: false,
    drollUsed: false,
    drollActive: false,
    drollSimulationEnabled: false,
    showDrollCutIn: false,
    harmoniaSimulationEnabled: false,
    harmoniaUsed: false,
    showHarmoniaCutIn: false,
    infiniteImpermanenceUsed: false,
    infiniteImpermanenceSimulationEnabled: false,
    showInfiniteImpermanenceCutIn: false,
    impulseSimulationEnabled: false,
    impulseUsed: false,
    showImpulseCutIn: false,
    zeusNegationUsed: false,
    beyondLockActive: false,
    isHistoryBatching: false,

    // Setters
    setBackgroundColor: (color) => set({ backgroundColor: color }),
    setFieldColor: (color) => set({ fieldColor: color }),
    setUseGradient: (use) => set({ useGradient: use }),
    setAshBlossomSimulationEnabled: (enabled) => set({ ashBlossomSimulationEnabled: enabled }),
    setDrollSimulationEnabled: (enabled) => set({ drollSimulationEnabled: enabled }),
    setHarmoniaSimulationEnabled: (enabled) => set({ harmoniaSimulationEnabled: enabled }),
    setInfiniteImpermanenceSimulationEnabled: (enabled) => set({ infiniteImpermanenceSimulationEnabled: enabled }),
    resetSummonCount: () => set({ summonCount: 0 }),
    setNibiruSimulationEnabled: (enabled: boolean) => set({ nibiruSimulationEnabled: enabled }),
    setImpulseSimulationEnabled: (enabled: boolean) => set({ impulseSimulationEnabled: enabled }),
    setSelectedDeckCardId: (id) => set({ selectedDeckCardId: id }),
    selectedDeckCardId: null,
    setFtkModeActive: (active) => set((state) => {
        const isTellBurnLog = (l: string) => l.includes('1000バーン（DDD狙撃王テル効果');
        const currentBurnCount = (state.logs || []).filter(isTellBurnLog).length;
        const computedLp = Math.max(0, 8000 - currentBurnCount * 1000);
        const nextLp = (typeof state.opponentLp === 'number' && state.opponentLp < 8000)
            ? Math.min(state.opponentLp, computedLp)
            : computedLp;

        const allKnownLogs = state.replayOriginalLogs
            || (state.jumpHistory.length > 0 && state.jumpHistory[0].logs)
            || (state.historySource && state.historySource[state.historySource.length - 1]?.logs)
            || state.logs
            || [];
        const chronologicalLogs = [...allKnownLogs].reverse();

        const syncSnapshots = (snaps?: Partial<GameState>[]) => {
            if (!snaps) return snaps;
            return snaps.map(snap => {
                const stepLogs = Array.isArray(snap.logs)
                    ? snap.logs
                    : chronologicalLogs.slice(0, snap.logCount ?? 0);
                const stepBurnCount = stepLogs.filter(isTellBurnLog).length;
                const stepComputedLp = Math.max(0, 8000 - stepBurnCount * 1000);
                const snapLp = (typeof snap.opponentLp === 'number' && snap.opponentLp < 8000)
                    ? Math.min(snap.opponentLp, stepComputedLp)
                    : stepComputedLp;
                return {
                    ...snap,
                    ftkModeActive: active,
                    opponentLp: snapLp,
                    ftkVictory: active && snapLp === 0,
                };
            });
        };

        return {
            ftkModeActive: active,
            opponentLp: nextLp,
            ftkVictory: active && nextLp === 0,
            history: syncSnapshots(state.history) || [],
            historySource: syncSnapshots(state.historySource),
            jumpHistory: state.jumpHistory.map(jh => ({
                ...jh,
                ftkModeActive: active,
                history: syncSnapshots(jh.history)
            }))
        };
    }),
    setDialogSize: (size) => set({ dialogSize: size }),

    activateNibiru: () => {
        const state = get();
        if (state.summonCount >= 5 && !state.nibiruUsed && state.nibiruSimulationEnabled) {
            set({ showNibiruCutIn: true, nibiruUsed: true });
            state.addLog(formatLog('log_nibiru_simplified'));
            get().pushHistory(true);
            setTimeout(() => {
                set({ showNibiruCutIn: false });

                const resolveNibiruEffect = () => {
                    const finalState = get();
                    useGameStore.setState({ isHistoryBatching: true });
                    try {
                        // Send all monsters to GY (P-Monsters to Extra Deck)
                        const targets = [...finalState.monsterZones, ...finalState.extraMonsterZones].filter(id => id !== null) as string[];

                        targets.forEach(id => {
                            const card = finalState.cards[id];
                            if (!card) return;

                            // Send attached materials to GY
                            const attachedMats = finalState.materials[id];
                            if (attachedMats && attachedMats.length > 0) {
                                attachedMats.forEach(matId => {
                                    finalState.moveCard(matId, 'GRAVEYARD', undefined, 'MATERIAL', false, false, undefined, true, true);
                                });
                            }

                            if (card.subType?.includes('PENDULUM')) {
                                finalState.moveCard(id, 'EXTRA_DECK', undefined, undefined, false, false, undefined, true, true);
                            } else {
                                finalState.moveCard(id, 'GRAVEYARD', undefined, undefined, false, false, undefined, true, true);
                            }
                        });

                        // Token Generation
                        const tokenId = `inst_${Date.now()}_nibiru_token`;
                        const tokenCard = { ...CARD_DATABASE['c_token_nibiru'], id: tokenId };
                        const newCards = { ...get().cards, [tokenId]: tokenCard };

                        // Find first empty center zone logic: Zone 2 is Center, then others if full. Both sides.
                        const finalStateAfterClear = get();
                        const monsterZones = [...finalStateAfterClear.monsterZones];
                        const targetIndex = monsterZones[2] === null ? 2 : monsterZones.findIndex(z => z === null);

                        if (targetIndex !== -1) {
                            monsterZones[targetIndex] = tokenId;
                        }
                        set({ cards: newCards, monsterZones });
                    } finally {
                        useGameStore.setState({ isHistoryBatching: false });
                        get().pushHistory(true);
                    }
                };

                const s2 = get();
                // Check if Zeus Ragnarok (c028) is face-up on the field
                const hasZeusRagnarok = [...s2.monsterZones, ...s2.extraMonsterZones].some(
                    (id) => id && s2.cards[id] && s2.cards[id].cardId === 'c028'
                );

                // Check for valid cost in GY: 1 "DD" card and 1 "Dark Contract" card
                let ddCardsInGy: string[] = [];
                let contractCardsInGy: string[] = [];

                s2.graveyard.forEach(id => {
                    const c = s2.cards[id];
                    if (!c) return;
                    if (c.name.includes('DD') || c.nameJa?.includes('DD')) ddCardsInGy.push(id);
                    if (c.name.includes('Dark Contract') || c.nameJa?.includes('契約書')) contractCardsInGy.push(id);
                });

                const canPayZeusCost = ddCardsInGy.length > 0 && contractCardsInGy.length > 0 && (ddCardsInGy.length + contractCardsInGy.length > 1 || (ddCardsInGy[0] !== contractCardsInGy[0]));

                if (hasZeusRagnarok && canPayZeusCost) {
                    s2.startEffectSelection(
                        s2.language === 'ja' ? '墓地の「DD」と「契約書」を除外し「DDD天空王ゼウス・ラグナロク」の効果で無効にしますか？' : 'Banish 1 "DD" and 1 "Dark Contract" from GY to negate with "DDDD Sky King Zeus Ragnarok"?',
                        [{ label: s2.language === 'ja' ? 'はい' : 'Yes', value: 'yes' }, { label: s2.language === 'ja' ? 'いいえ' : 'No', value: 'no' }],
                        (choice: string) => {
                            if (choice === 'yes') {
                                const s3 = get();
                                s3.startSearch(
                                    (c: any) => ddCardsInGy.includes(c.id),
                                    (ddToBanish: string) => {
                                        const s4 = get();
                                        s4.startSearch(
                                            (c: any) => contractCardsInGy.includes(c.id) && c.id !== ddToBanish,
                                            (contractToBanish: string) => {
                                                const s5 = get();
                                                const ddName = getCardName(s5.cards[ddToBanish], s5.language);
                                                const contractName = getCardName(s5.cards[contractToBanish], s5.language);
                                                s5.moveCard(ddToBanish, 'BANISHED', undefined, undefined, false, false, undefined, true);
                                                s5.moveCard(contractToBanish, 'BANISHED', undefined, undefined, false, false, undefined, true);
                                                s5.addLog(formatLog('log_zeus_negate_success', {
                                                    cost1: ddName,
                                                    cost2: contractName,
                                                    target: s5.language === 'ja' ? 'ニビル' : 'Nibiru'
                                                }));
                                            },
                                            s4.language === 'ja' ? '無効化コストとして除外する「契約書」カードを選択' : 'Select "Dark Contract" to banish',
                                            s4.graveyard
                                        );
                                    },
                                    s3.language === 'ja' ? '無効化コストとして除外する「DD」カードを選択' : 'Select "DD" card to banish',
                                    s3.graveyard
                                );
                            } else {
                                resolveNibiruEffect();
                            }
                        }
                    );
                } else {
                    resolveNibiruEffect();
                }

            }, 800);
        }
    },


    logOrder: 'oldest',
    toggleLogOrder: () => set((state) => ({ logOrder: state.logOrder === 'newest' ? 'oldest' : 'newest' })),
    showZoneInLog: false,
    toggleShowZoneInLog: () => set((state) => ({ showZoneInLog: !state.showZoneInLog })),

    logs: [],
    cards: {},
    turnEffectUsage: {},
    cardFlags: {},
    triggerCandidates: [],
    history: [],
    pendulumCandidates: [],
    cardPropertyModifiers: {},

    isDragging: false,
    activeDragId: null,

    isLinkSummoningActive: false,
    isMaterialMove: false,
    isTellBuffActive: false,
    isEffectActivated: false,
    isPendulumProcessing: false,
    initialExtraDeckCardIds: [],
    lastEffectSourceId: null,
    isReplaying: false,
    replaySpeed: 1,
    replayAnimations: null,
    replayAnimDuration: 200,
    cycleReplaySpeed: () => set((state) => ({ replaySpeed: state.replaySpeed >= 5 ? 1 : state.replaySpeed + 1 })),
    activeEffectCardId: null,
    activeReplayCardId: null,
    activeReplayInstanceId: null,
    activeReplayZone: null,
    activeReplayEffectType: null,
    modalQueue: [],
    pendingChain: [],
    pendingEffects: [],
    isBatching: false,
    originalZoneOrder: null,
    currentStepIndex: -1,
    historySource: undefined,
    replayOriginalLogs: null,
    jumpHistory: [],
    language: 'ja',
    toggleLanguage: () => set((state: any) => ({ language: state.language === 'en' ? 'ja' : 'en' })),
    setLanguage: (lang: 'en' | 'ja') => set({ language: lang }),
    searchState: { isOpen: false, filter: null, onSelect: null, prompt: undefined, source: undefined },
    effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
    targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
    zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null },
    targetingMode: 'normal',
    selectedCards: [],
    addSelectedCard: (id: string) => set((state: any) => ({ selectedCards: [...state.selectedCards, id] })),
    clearSelectedCards: () => set({ selectedCards: [] }),
    pendulumSummonCount: 0,
    pendulumSummonLimit: 1,


    incrementPendulumSummonLimit: () => {
        get().pushHistory();
        set((state: any) => ({ pendulumSummonLimit: state.pendulumSummonLimit + 1 }));
    },
    modifyCardProperty: (cardId, property, value, operation) => {
        get().pushHistory();
        set((state) => {
            const modifiers = { ...state.cardPropertyModifiers };
            if (!modifiers[cardId]) modifiers[cardId] = {};

            const currentMod = modifiers[cardId];
            const baseValue = state.cards[cardId][property] || 0;
            const prevModVal = currentMod[property] !== undefined ? currentMod[property] : baseValue;

            let newValue = operation === 'set' ? value : (prevModVal! + value);

            if (property === 'level' && newValue < 1) newValue = 1;

            modifiers[cardId] = { ...currentMod, [property]: newValue };
            return { cardPropertyModifiers: modifiers };
        });
    },

    processPendingEffects: () => {
        const effects = get().pendingEffects;
        if (effects.length > 0) {
            useGameStore.setState({ pendingEffects: [] });
            effects.forEach(e => e());
        }
    },

    isPendulumSummoning: false,

    processUiQueue: () => {
        const state = get();
        if (state.effectSelectionState.isOpen || state.targetingState.isOpen || state.searchState.isOpen || state.zoneSelectionState.isOpen || state.isPendulumSummoning) {
            return; // UI is busy
        }

        if (state.pendingEffects.length > 0) {
            get().processPendingEffects();
            return;
        }

        // Check Pending Chain
        if (state.pendingChain.length > 0) {
            if (state.pendingChain.length === 1) {
                // Auto execute last remaining
                const next = state.pendingChain[0];
                useGameStore.setState({ pendingChain: [] });
                next.execute();
            } else {
                // Multiple triggers: Prompt User
                // We open Effect Selection to choose which to activate NEXT.
                // Sort Pending Chain for UI (Chain Blocking Support: Count Surveyor > Scale Surveyor)
                // This puts Count Surveyor first, so user picks it as Chain 1 (protected), and Scale as Chain 2.
                const priority = ['Count Surveyor', 'Scale Surveyor'];
                const sortedChain = [...state.pendingChain].sort((a, b) => {
                    const pA = priority.findIndex(p => a.label.includes(p));
                    const pB = priority.findIndex(p => b.label.includes(p));
                    if (pA !== -1 && pB !== -1) return pA - pB;
                    if (pA !== -1) return -1;
                    if (pB !== -1) return 1;
                    return 0;
                });

                const options = sortedChain.map(item => ({ label: item.label, value: item.id }));

                useGameStore.setState({
                    effectSelectionState: {
                        isOpen: true,
                        title: formatLog('prompt_chain_order'),
                        options,
                        onSelect: (selectedId) => {
                            const selected = state.pendingChain.find(p => p.id === selectedId);
                            const remaining = state.pendingChain.filter(p => p.id !== selectedId);

                            // Close modal (handled by onSelect wrapper usually, but here we set state directly?)
                            // startEffectSelection wrapper logic:
                            // onSelect: (val) => { close; onSelect(val); processUiQueue(); }
                            // BUT here we are skipping startEffectSelection wrapper and setting state directly.
                            // So we must handle close/execute manually?
                            // Actually, let's use the standard `startEffectSelection` logic?
                            // No, `startEffectSelection` would QUEUE it if `isBatching` is true (it shouldn't be here) or if UI is busy (it is, we are opening it).
                            // We are `processUiQueue`. We are the manager.
                            // We just set State.

                            useGameStore.setState({
                                effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
                                pendingChain: remaining
                            });

                            if (selected) {
                                selected.execute();
                            } else {
                                get().processUiQueue(); // Fallback
                            }
                        }
                    }
                });
            }
            return;
        }

        // Check Modal Queue
        if (state.modalQueue.length > 0) {
            const next = state.modalQueue[0];
            useGameStore.setState({ modalQueue: state.modalQueue.slice(1) });
            next();
            return;
        }

        // If we reach here, the Queue is empty and UI is not busy.
        // Release the Global Lock.
        if (state.isEffectActivated) {
            useGameStore.setState({ isEffectActivated: false, isHistoryBatching: false });
            get().pushHistory();
            useGameStore.setState({ activeEffectCardId: null });
        }
    },







    initializeGame: (cardDefs, deckList) => {
        // Generate instances
        const cards: { [id: string]: Card } = {};
        const deck: string[] = [];
        const extraDeck: string[] = [];
        const initialExtraDeckCardIds: string[] = [];

        deckList.forEach((cid, index) => {
            const instanceId = `inst_${cid}_${index}`;
            const def = cardDefs[cid];
            if (def) {
                cards[instanceId] = {
                    ...def,
                    id: instanceId,
                    cardId: cid
                };

                // Extra Deck Logic
                const st = def.subType ? def.subType.toUpperCase() : '';
                if (st.includes('FUSION') || st.includes('SYNCHRO') || st.includes('XYZ') || st.includes('LINK')) {
                    extraDeck.push(instanceId);
                    // Track the cardId (not instance) as initial EX deck card
                    if (!initialExtraDeckCardIds.includes(cid)) {
                        initialExtraDeckCardIds.push(cid);
                    }
                } else {
                    deck.push(instanceId);
                }
            }
        });

        // Shuffle deck - REMOVED per user request to maintain initial sorting

        const sortedExtraDeck = sortExtraDeck(extraDeck, cards);

        set({
            cards,
            deck,
            hand: [],
            graveyard: [],
            banished: [],
            extraDeck: sortedExtraDeck,
            monsterZones: [null, null, null, null, null],
            spellTrapZones: [null, null, null, null, null],
            fieldZone: null,
            extraMonsterZones: [null, null],
            lp: 8000,
            opponentLp: 8000,
            ftkVictory: false,
            normalSummonUsed: false,
            materials: {},
            backgroundColor: '#FFFFFF', // Default White
            fieldColor: 'rgb(80, 80, 80)', // Default R80 G80 B80
            useGradient: false, // Default No Gradient
            // selectedCardForMove: null, // REMOVED
            cardPropertyModifiers: {},
            pendulumSummonLimit: 1, // Default Limit
            pendulumSummonCount: 0,
            isPendulumSummoning: false,
            logs: [],
            turnEffectUsage: {},
            isLinkSummoningActive: false,
            isMaterialMove: false,
            isTellBuffActive: false,
            lastEffectSourceId: null,
            initialExtraDeckCardIds, // Set initial EX deck card IDs

            cardFlags: {},
            triggerCandidates: [], // Reset triggers
            modalQueue: [],
            pendingChain: [],
            pendingEffects: [],
            isBatching: false,
            searchState: { isOpen: false, filter: null, onSelect: null, prompt: undefined, source: undefined },
            effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
            targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
            zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null },
            history: [], // Reset history
            currentStepIndex: -1, // Initialize currentStepIndex
            isHistoryBatching: false,

            // Handtraps & Simulation Flags
            ashBlossomUsed: false,
            showAshBlossomCutIn: false,
            drollUsed: false,
            drollActive: false,
            showDrollCutIn: false,
            harmoniaUsed: false,
            showHarmoniaCutIn: false,
            infiniteImpermanenceUsed: false,
            showInfiniteImpermanenceCutIn: false,
            nibiruUsed: false,
            summonCount: 0,
            showNibiruCutIn: false,
            zeusNegationUsed: false,
            impulseUsed: false,
            showImpulseCutIn: false,
        });
    },


    moveCard: (cardId, toZone, toIndex = 0, fromLocation = undefined, suppressTrigger = false, isSpecialSummon = false, summonVariant = undefined, skipLog = false, suppressHistoryPush = false) => {
        if (get().isDragging) {
            useGameStore.setState({ activeEffectCardId: null });
        }
        if (!suppressHistoryPush) {
            get().pushHistory();
        }
        const startState = get(); // Fresh state before move
        const state = startState; // Alias for compatibility with existing code
        const { isDragging, activeDragId } = startState;

        // Infer fromLocation if not provided (Hoisted for accurate Effect Logic)
        let determinedFromLocation = fromLocation;
        if (!determinedFromLocation) {
            if (startState.hand.includes(cardId)) determinedFromLocation = 'HAND';
            else if (startState.deck.includes(cardId)) determinedFromLocation = 'DECK';
            else if (startState.graveyard.includes(cardId)) determinedFromLocation = 'GRAVEYARD';
            else if (startState.banished.includes(cardId)) determinedFromLocation = 'BANISHED';
            else if (startState.extraDeck.includes(cardId)) determinedFromLocation = 'EXTRA_DECK';
            else if (startState.monsterZones.includes(cardId)) determinedFromLocation = 'MONSTER_ZONE';
            else if (startState.spellTrapZones.includes(cardId)) determinedFromLocation = 'SPELL_TRAP_ZONE';
            else if (startState.fieldZone === cardId) determinedFromLocation = 'FIELD_ZONE';
            else if (startState.extraMonsterZones.includes(cardId)) determinedFromLocation = 'EXTRA_MONSTER_ZONE';
            else if (Object.values(startState.materials).some(mats => mats.includes(cardId))) determinedFromLocation = 'MATERIAL';
            else determinedFromLocation = 'DECK'; // Fallback

            if (!determinedFromLocation || determinedFromLocation === 'HAND') {
                // console.log(`Debug moveCard Inference: Card ${cardId} (${startState.cards[cardId]?.name}) detected in ${determinedFromLocation}. Hand includes? ${startState.hand.includes(cardId)}`);
            }
        }

        // Block Special Summon of restricted Arc Crisis (c032) from Extra Deck
        const cardDef = startState.cards[cardId];
        if (cardDef?.cardId === 'c032' && determinedFromLocation === 'EXTRA_DECK' && (toZone === 'MONSTER_ZONE' || toZone === 'EXTRA_MONSTER_ZONE') && startState.turnEffectUsage['c032_cannot_summon']) {
            const s = get();
            s.addLog(s.language === 'ja'
                ? 'このターン、アーク・クライシスは特殊召喚できません。'
                : 'Arc Crisis cannot be Special Summoned this turn.');
            return;
        }

        // Block Special Summon of restricted non-DD Extra Deck monsters (c038, c046) if Gilgamesh, Zero King, or Orthros was used
        if ((cardDef?.cardId === 'c038' || cardDef?.cardId === 'c046') && determinedFromLocation === 'EXTRA_DECK' && (toZone === 'MONSTER_ZONE' || toZone === 'EXTRA_MONSTER_ZONE')) {
            const isGilgameshUsed = (startState.turnEffectUsage['c017'] || 0) > 0;
            const isZeroKingUsed = (startState.turnEffectUsage['c034'] || 0) > 0;
            const isOrthrosHandSSUsed = (startState.turnEffectUsage['c011_hand_ss'] || 0) > 0;

            if (isGilgameshUsed || isZeroKingUsed || isOrthrosHandSSUsed) {
                const s = get();
                s.addLog(s.language === 'ja'
                    ? 'ビルガメス、零王の契約書、またはオルトロスの効果を発動したターン、このカードは特殊召喚できません。'
                    : 'Cannot Special Summon this card if the effect of Gilgamesh, Dark Contract with the Zero King, or Orthros was activated this turn.');
                return;
            }
        }

        // 1. Block Graveyard <-> Banished Drag (User Request)
        if (isDragging && determinedFromLocation === 'GRAVEYARD' && toZone === 'BANISHED') {
            const s = get();
            s.addLog(formatLog('log_error_condition'));
            return;
        }
        if (isDragging && determinedFromLocation === 'BANISHED' && toZone === 'GRAVEYARD') {
            const s = get();
            s.addLog(formatLog('log_error_condition'));
            return;
        }

        // Logic to clear c030_locked flag if moving out of P-Zone (or field)
        // ... (existing logic)

        // Reset Orthros (c011) HOPT when placed in P-Zone (Manual or Effect)
        const movingCard = state.cards[cardId];
        if (movingCard?.cardId === 'c011' && toZone === 'SPELL_TRAP_ZONE') {
            const usage = { ...state.turnEffectUsage };
            delete usage['c011'];
            useGameStore.setState({ turnEffectUsage: usage });
        }

        // Reset Tell (c021) instance-specific effect usage when it leaves the field (Monster Zones)
        if (movingCard?.cardId === 'c021' && (determinedFromLocation === 'MONSTER_ZONE' || determinedFromLocation === 'EXTRA_MONSTER_ZONE')) {
            if (toZone !== 'MONSTER_ZONE' && toZone !== 'EXTRA_MONSTER_ZONE') {
                const usage = { ...state.turnEffectUsage };
                delete usage[`c021_detach_${cardId}`];
                useGameStore.setState({ turnEffectUsage: usage });
            }
        }

        // Clear Trigger Candidates logic REMOVED (Ensures Temujin/Ragnarok triggers persist during complex effect resolutions like Gilgamesh)
        // if (startState.triggerCandidates.length > 0 && !suppressTrigger) {
        //     useGameStore.setState({ triggerCandidates: [] });
        // }


        // 0. EMZ Restriction (Block drag if other is occupied)
        if (toZone === 'EXTRA_MONSTER_ZONE' && !isSpecialSummon && !suppressTrigger) {
            const otherIdx = toIndex === 0 ? 1 : 0;
            if (startState.extraMonsterZones[otherIdx] !== null) {
                const s = get();
                s.addLog(formatLog('log_emz_restriction'));
                return;
            }
        }

        // --- START BATCHING ---
        const wasBatching = state.isBatching;
        if (!wasBatching) {
            useGameStore.setState({ isBatching: true, isLinkSummoningActive: false });
        }

        try {
            // Intercept Manual Link Summon (Async Check)
            // Gilgamesh (c017) Logic: Link-2 (2 DD Monsters)
            const store = get(); // Use get() to ensure fresh state within the try block
            const cardDef = store.cards[cardId];

            if (!isSpecialSummon && !suppressTrigger && toZone === 'EXTRA_MONSTER_ZONE' && store.extraDeck.includes(cardId) && cardDef?.cardId === 'c017') {
                // Check Materials (2 DD Monsters)
                // Valid locations for materials: Monster Zones only? Link Summon uses face-up monsters.
                const candidates = [...store.monsterZones, ...store.extraMonsterZones]
                    .filter(id => id && store.cards[id].name.includes('DD') && store.cards[id].cardId !== 'c038' && store.cards[id].cardId !== 'c046' && !store.cardFlags[id]?.includes('isHarmoniaPlaced'));

                if (candidates.length < 2) {
                    const s = get();
                    s.addLog(formatLog('log_gilgamesh_req_fail'));
                    return; // Abort
                }

                useGameStore.setState({ isHistoryBatching: true }); // Start batching before material selection
                store.startTargeting(
                    (c) => (store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id)) && c.name.includes('DD') && c.cardId !== 'c038' && c.cardId !== 'c046' && !store.cardFlags[c.id]?.includes('isHarmoniaPlaced'),
                    (mat1) => {
                        store.startTargeting(
                            (c) => (store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id)) && c.name.includes('DD') && c.id !== mat1 && c.cardId !== 'c038' && c.cardId !== 'c046' && !store.cardFlags[c.id]?.includes('isHarmoniaPlaced'),
                            (mat2) => {
                                const s = get();
                                s.addLog(formatLog('log_link_material_select', { card: getCardName(store.cards[mat2], store.language) }));

                                const m1Loc = store.monsterZones.includes(mat1) ? 'MONSTER_ZONE' : 'EXTRA_MONSTER_ZONE';
                                const m2Loc = store.monsterZones.includes(mat2) ? 'MONSTER_ZONE' : 'EXTRA_MONSTER_ZONE';

                                get().resolveLinkSummon(cardId, [mat1, mat2], toZone, toIndex);

                                // Trigger Check: Orthros in Hand?
                                const s2 = get();
                                const orthrosId = s2.hand.find(id => s2.cards[id].cardId === 'c011');
                                if (orthrosId) {
                                    useGameStore.setState(prev => ({ triggerCandidates: [...prev.triggerCandidates, orthrosId] }));
                                }
                            }
                        );
                    }
                );
                return; // Abort initial move
            }

            // Intercept Manual Link Summon (Async Check) - DDD Sky King Zeus Ragnarok (c028)
            // Requirements: 2+ "DD" Monsters. Link-3.
            // Custom Rule: Can use "Gilgamesh + 1 DD Monster" (Gilgamesh treated as 2).
            if (!isSpecialSummon && !suppressTrigger && toZone === 'EXTRA_MONSTER_ZONE' && store.extraDeck.includes(cardId) && cardDef?.cardId === 'c028') {
                const candidates = [...store.monsterZones, ...store.extraMonsterZones]
                    .filter((id): id is string => id !== null && store.cards[id].name.includes('DD') && store.cards[id].cardId !== 'c038' && store.cards[id].cardId !== 'c046' && !store.cardFlags[id]?.includes('isHarmoniaPlaced'));

                // Auto-detect Gilgamesh combo capability
                const gilgameshId = candidates.find(id => store.cards[id].cardId === 'c017');

                if (!gilgameshId && candidates.length < 3) {
                    get().addLog(formatLog('log_ragnarok_req_fail'));
                    return;
                }

                // Recursive Selection Logic
                useGameStore.setState({ isHistoryBatching: true }); // Start batching for Ragnarok link selection
                const selectedMaterials: string[] = [];
                let currentRating = 0;

                const checkCompletion = () => {
                    return currentRating === 3 && selectedMaterials.length >= 2;
                };

                const selectNext = () => {
                    if (checkCompletion()) {
                        // Execute Summon
                        const s = get();
                        const materialsText = selectedMaterials.map(id => getCardName(s.cards[id], s.language)).join(', ');
                        s.addLog(formatLog('log_ragnarok_link_start', { materials: materialsText }));

                        get().resolveLinkSummon(cardId, selectedMaterials, toZone, toIndex);
                        return;
                    }

                    if (currentRating >= 3) {
                        get().addLog(formatLog('log_error_condition'));
                        return;
                    }

                    const currentS = useGameStore.getState();
                    currentS.addLog(formatLog('prompt_select_link_material', { current: currentRating.toString(), max: '3' }));
                    currentS.startTargeting(
                        (c) => {
                            const cs = useGameStore.getState();
                            const onField = cs.monsterZones.includes(c.id) || cs.extraMonsterZones.includes(c.id);
                            if (!onField) return false;
                            if (cs.cardFlags[c.id]?.includes('isHarmoniaPlaced')) return false;
                            if (!c.name.includes('DD')) return false;
                            if (c.cardId === 'c038' || c.cardId === 'c046') return false;
                            if (selectedMaterials.includes(c.id)) return false;
                            return true;
                        },
                        (mid) => {
                            const cs = useGameStore.getState();
                            const card = cs.cards[mid];
                            selectedMaterials.push(mid);

                            if (card.cardId === 'c017') {
                                if (selectedMaterials.length >= 3) {
                                    currentRating += 1;
                                    selectNext();
                                } else {
                                    if (currentRating === 2) {
                                        currentRating += 1;
                                        selectNext();
                                    } else {
                                        cs.startEffectSelection(
                                            formatLog('prompt_gilgamesh_count_as_2'),
                                            [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                                            (choice) => {
                                                if (choice === 'yes') {
                                                    currentRating += 2;
                                                } else {
                                                    currentRating += 1;
                                                }
                                                selectNext();
                                            }
                                        );
                                    }
                                }
                            } else {
                                currentRating += 1;
                                selectNext();
                            }
                        }
                    );
                };

                selectNext();
                return; // Abort initial move
            }

            // Intercept Manual Link Summon - Beyond the Pendulum (c038)
            // Requirements: 2 monsters including a Pendulum Monster. Link-2.
            // Constraints: Cannot summon if "Gilgamesh", "Zero King" or "Orthros hand SS" was used this turn.
            if (!isSpecialSummon && !suppressTrigger && (toZone === 'EXTRA_MONSTER_ZONE' || toZone === 'MONSTER_ZONE') && store.extraDeck.includes(cardId) && cardDef?.cardId === 'c038') {
                const isGilgameshUsed = (store.turnEffectUsage['c017'] || 0) > 0;
                const isZeroKingUsed = (store.turnEffectUsage['c034'] || 0) > 0;
                const isOrthrosHandSSUsed = (store.turnEffectUsage['c011_hand_ss'] || 0) > 0;

                if (isGilgameshUsed || isZeroKingUsed || isOrthrosHandSSUsed) {
                    store.addLog(store.language === 'ja'
                        ? 'ビルガメス、零王の契約書、またはオルトロスの効果を発動したターン、このカードは特殊召喚できません。'
                        : 'Cannot Special Summon this card if the effect of Gilgamesh, Dark Contract with the Zero King, or Orthros was activated this turn.');
                    return;
                }

                const candidates = [...store.monsterZones, ...store.extraMonsterZones]
                    .filter((id): id is string => id !== null && store.cards[id].cardId !== 'c046' && !store.cardFlags[id]?.includes('isHarmoniaPlaced'));

                // Need at least 2 monsters on field
                if (candidates.length < 2) {
                    store.addLog(store.language === 'ja' ? 'リンク素材が不足しています。' : 'Insufficient Link Materials.');
                    return;
                }

                // Need at least 1 Pendulum Monster among candidates
                const hasPendulum = candidates.some(id => store.cards[id].subType?.includes('PENDULUM'));
                if (!hasPendulum) {
                    store.addLog(store.language === 'ja' ? 'ペンデュラムモンスター1体を含むモンスター2体を素材にする必要があります。' : 'Requires 2 monsters including a Pendulum Monster as material.');
                    return;
                }

                useGameStore.setState({ isHistoryBatching: true });
                // Select Material 1
                store.startTargeting(
                    (c) => (store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id)) && c.cardId !== 'c046' && !store.cardFlags[c.id]?.includes('isHarmoniaPlaced'),
                    (mat1) => {
                        // Select Material 2
                        store.startTargeting(
                            (c) => (store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id)) && c.id !== mat1 && c.cardId !== 'c046' && !store.cardFlags[c.id]?.includes('isHarmoniaPlaced'),
                            (mat2) => {
                                // Link placement validation for Main Monster Zone
                                if (toZone === 'MONSTER_ZONE') {
                                    const emz0Card = store.extraMonsterZones[0] ? store.cards[store.extraMonsterZones[0]] : null;
                                    const emz1Card = store.extraMonsterZones[1] ? store.cards[store.extraMonsterZones[1]] : null;
                                    let validZones: number[] = [];
                                    
                                    if (emz0Card) {
                                        if (emz0Card.cardId === 'c017') validZones.push(0, 2);
                                        else if (emz0Card.cardId === 'c028') validZones.push(0, 1, 2);
                                        else if (emz0Card.cardId === 'c038') validZones.push(0, 2);
                                        else if (emz0Card.cardId === 'c046') validZones.push(1);
                                    }
                                    if (emz1Card) {
                                        if (emz1Card.cardId === 'c017') validZones.push(2, 4);
                                        else if (emz1Card.cardId === 'c028') validZones.push(2, 3, 4);
                                        else if (emz1Card.cardId === 'c038') validZones.push(2, 4);
                                        else if (emz1Card.cardId === 'c046') validZones.push(3);
                                    }
                                    
                                    if (!validZones.includes(toIndex)) {
                                        store.addLog(store.language === 'ja'
                                            ? 'ビルガメス、ゼウス、またはデスキャスターのリンク先でなければメインモンスターゾーンにリンク召喚できません。'
                                            : 'Can only Link Summon to a Main Monster Zone pointed to by Gilgamesh, Zeus, or Deathcaster.');
                                        useGameStore.setState({ isHistoryBatching: false });
                                        store.processUiQueue();
                                        return;
                                    }
                                }

                                // Check if at least one selected material is a Pendulum Monster
                                const m1 = store.cards[mat1];
                                const m2 = store.cards[mat2];
                                const isM1Pend = m1.subType?.includes('PENDULUM');
                                const isM2Pend = m2.subType?.includes('PENDULUM');

                                if (!isM1Pend && !isM2Pend) {
                                    store.addLog(store.language === 'ja'
                                        ? 'リンク素材にペンデュラムモンスターを含める必要があります。'
                                        : 'Link materials must include a Pendulum Monster.');
                                    useGameStore.setState({ isHistoryBatching: false });
                                    store.processUiQueue();
                                    return;
                                }

                                const s = get();
                                const materialsText = [mat1, mat2].map(id => getCardName(s.cards[id], s.language)).join(', ');
                                s.addLog(s.language === 'ja'
                                    ? `素材 [${materialsText}] で軌跡の魔術師をリンク召喚！`
                                    : `Link Summon Beyond the Pendulum using [${materialsText}]!`);

                                get().resolveLinkSummon(cardId, [mat1, mat2], toZone, toIndex);
                            }
                        );
                    }
                );
                return; // Abort initial move
            }

            // Intercept Manual Link Summon - Muckraker From the Underworld (c046)
            // Requirements: 2 monsters. Link-2.
            // Constraints: Cannot summon if "Gilgamesh", "Zero King" or "Orthros hand SS" was used this turn.
            if (!isSpecialSummon && !suppressTrigger && (toZone === 'EXTRA_MONSTER_ZONE' || toZone === 'MONSTER_ZONE') && store.extraDeck.includes(cardId) && cardDef?.cardId === 'c046') {
                const isGilgameshUsed = (store.turnEffectUsage['c017'] || 0) > 0;
                const isZeroKingUsed = (store.turnEffectUsage['c034'] || 0) > 0;
                const isOrthrosHandSSUsed = (store.turnEffectUsage['c011_hand_ss'] || 0) > 0;

                if (isGilgameshUsed || isZeroKingUsed || isOrthrosHandSSUsed) {
                    store.addLog(store.language === 'ja'
                        ? 'ビルガメス、零王の契約書、またはオルトロスの効果を発動したターン、このカードは特殊召喚できません。'
                        : 'Cannot Special Summon this card if the effect of Gilgamesh, Dark Contract with the Zero King, or Orthros was activated this turn.');
                    return;
                }

                const candidates = [...store.monsterZones, ...store.extraMonsterZones]
                    .filter((id): id is string => id !== null && !store.cardFlags[id]?.includes('isHarmoniaPlaced'));

                // Need at least 2 monsters on field
                if (candidates.length < 2) {
                    store.addLog(store.language === 'ja' ? 'リンク素材が不足しています。' : 'Insufficient Link Materials.');
                    return;
                }

                useGameStore.setState({ isHistoryBatching: true });
                // Select Material 1
                store.startTargeting(
                    (c) => (store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id)) && !store.cardFlags[c.id]?.includes('isHarmoniaPlaced'),
                    (mat1) => {
                        // Select Material 2
                        store.startTargeting(
                            (c) => (store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id)) && c.id !== mat1 && !store.cardFlags[c.id]?.includes('isHarmoniaPlaced'),
                            (mat2) => {
                                // Link placement validation for Main Monster Zone
                                if (toZone === 'MONSTER_ZONE') {
                                    const emz0Card = store.extraMonsterZones[0] ? store.cards[store.extraMonsterZones[0]] : null;
                                    const emz1Card = store.extraMonsterZones[1] ? store.cards[store.extraMonsterZones[1]] : null;
                                    let validZones: number[] = [];
                                    
                                    if (emz0Card) {
                                        if (emz0Card.cardId === 'c017') validZones.push(0, 2);
                                        else if (emz0Card.cardId === 'c028') validZones.push(0, 1, 2);
                                        else if (emz0Card.cardId === 'c038') validZones.push(0, 2);
                                        else if (emz0Card.cardId === 'c046') validZones.push(1);
                                        else if (emz0Card.cardId === 'c047') validZones.push(0);
                                    }
                                    if (emz1Card) {
                                        if (emz1Card.cardId === 'c017') validZones.push(2, 4);
                                        else if (emz1Card.cardId === 'c028') validZones.push(2, 3, 4);
                                        else if (emz1Card.cardId === 'c038') validZones.push(2, 4);
                                        else if (emz1Card.cardId === 'c046') validZones.push(3);
                                        else if (emz1Card.cardId === 'c047') validZones.push(2);
                                    }
                                    
                                    if (!validZones.includes(toIndex)) {
                                        store.addLog(store.language === 'ja'
                                            ? 'ビルガメス、ゼウス、またはデスキャスターのリンク先でなければメインモンスターゾーンにリンク召喚できません。'
                                            : 'Can only Link Summon to a Main Monster Zone pointed to by Gilgamesh, Zeus, or Deathcaster.');
                                        useGameStore.setState({ isHistoryBatching: false });
                                        store.processUiQueue();
                                        return;
                                    }
                                }

                                const s = get();
                                const materialsText = [mat1, mat2].map(id => getCardName(s.cards[id], s.language)).join(', ');
                                s.addLog(s.language === 'ja'
                                    ? `素材 [${materialsText}] で魔界特派員デスキャスターをリンク召喚！`
                                    : `Link Summon Muckraker From the Underworld using [${materialsText}]!`);

                                get().resolveLinkSummon(cardId, [mat1, mat2], toZone, toIndex);
                            }
                        );
                    }
                );
                return; // Abort initial move
            }

            // Intercept Manual Link Summon - Gravity Controller (c047)
            // Requirements: 1 non-Link monster in Extra Monster Zone. Link-1.
            // Constraints: Cannot summon if "Gilgamesh", "Zero King" or "Orthros hand SS" was used this turn.
            if (!isSpecialSummon && !suppressTrigger && (toZone === 'EXTRA_MONSTER_ZONE' || toZone === 'MONSTER_ZONE') && store.extraDeck.includes(cardId) && cardDef?.cardId === 'c047') {
                const isGilgameshUsed = (store.turnEffectUsage['c017'] || 0) > 0;
                const isZeroKingUsed = (store.turnEffectUsage['c034'] || 0) > 0;
                const isOrthrosHandSSUsed = (store.turnEffectUsage['c011_hand_ss'] || 0) > 0;

                if (isGilgameshUsed || isZeroKingUsed || isOrthrosHandSSUsed) {
                    store.addLog(store.language === 'ja'
                        ? 'ビルガメス、零王の契約書、またはオルトロスの効果を発動したターン、このカードは特殊召喚できません。'
                        : 'Cannot Special Summon this card if the effect of Gilgamesh, Dark Contract with the Zero King, or Orthros was activated this turn.');
                    return;
                }

                const emzCandidates = store.extraMonsterZones
                    .filter((id): id is string => id !== null && !store.cards[id]?.subType?.includes('LINK') && !store.cardFlags[id]?.includes('isHarmoniaPlaced'));

                if (emzCandidates.length < 1) {
                    store.addLog(store.language === 'ja'
                        ? 'EXモンスターゾーンにリンクモンスター以外のモンスターが存在しません。'
                        : 'No non-Link monster in Extra Monster Zone for Link Material.');
                    return;
                }

                useGameStore.setState({ isHistoryBatching: true });
                store.startTargeting(
                    (c) => store.extraMonsterZones.includes(c.id) && !c.subType?.includes('LINK') && !store.cardFlags[c.id]?.includes('isHarmoniaPlaced'),
                    (mat1) => {
                        const s = get();
                        const materialText = getCardName(s.cards[mat1], s.language);
                        s.addLog(s.language === 'ja'
                            ? `素材 [${materialText}] でグラヴィティ・コントローラーをリンク召喚！`
                            : `Link Summon Gravity Controller using [${materialText}]!`);

                        get().resolveLinkSummon(cardId, [mat1], toZone, toIndex);
                    }
                );
                return; // Abort initial move
            }

            // Trigger Flags (to be used post-flush)
            let isDestructionEvt = false;
            let isDDDOrContractDestroyed = false;
            let isArkCrisisDestroyed = false;
            let isCaesarGraveEvt = false;
            let detachedMaterials: string[] = [];

            set((state) => {
                const { cards } = state;
                const card = cards[cardId];
                if (!card) return state;

                let isNormalSummon = false;
                let logWarnings = '';
                // --- Rules Check ---
                // Normal Summon Limit & Tribute Logic
                if (toZone === 'MONSTER_ZONE' && state.hand.includes(cardId)) {
                    // Determine if this is a Normal Summon (Monster from Hand to MZ)
                    // Exception: Special Summon effects (handled by effects, not raw moveCard usually?)
                    // Assuming Drag&Drop from Hand to MZ is Normal Summon / Set.

                    // 1. Check if already Normal Summoned this turn
                    // 1. Check if already Normal Summoned this turn
                    // 1. Check if already Normal Summoned this turn
                    if (state.normalSummonUsed && !isSpecialSummon) {
                        return state;
                    }

                    // 2. Tribute Logic
                    if (!isSpecialSummon && card.level && card.level >= 5) {
                        const tributeCount = state.monsterZones.filter(id => id).length;
                        const req = (card.level >= 7 && card.cardId !== 'c039') ? 2 : 1;
                        if (tributeCount < req) {
                            // User Request: Allow SS-like behavior via Drag.
                            // Instead of blocking, we just Log a warning.
                            // logWarnings += ` ${formatLog('log_warn_tribute', { level: card.level?.toString() || '0' })}`;
                        } else {
                            if (!isSpecialSummon) {
                                isNormalSummon = true;
                            }
                            // Warn to tribute
                            // We can't easily auto-tribute.
                            // We will Allow the move, but Log instruction.
                            // "Please manually send X monsters to GY."
                            logWarnings += ` ${formatLog('log_warn_manual_tribute')}`;
                        }
                    } else {
                        if (!isSpecialSummon) {
                            isNormalSummon = true;
                        }
                    }
                }

                // Helper to remove from source
                const removeFromSource = (s: GameState, cId: string) => {
                    const newDeck = s.deck.filter(id => id !== cId);
                    const newHand = s.hand.filter(id => id !== cId);
                    const newGrave = s.graveyard.filter(id => id !== cId);
                    const newBanished = s.banished.filter(id => id !== cId);
                    const newExtra = s.extraDeck.filter(id => id !== cId);
                    const newMZ = s.monsterZones.map(id => id === cId ? null : id);
                    const newSTZ = s.spellTrapZones.map(id => id === cId ? null : id);
                    const newFZ = s.fieldZone === cId ? null : s.fieldZone;
                    const newEMZ = s.extraMonsterZones.map(id => id === cId ? null : id);

                    // Update Materials: Remove cId from ANY material list
                    const newMaterials: { [key: string]: string[] } = {};
                    Object.keys(s.materials).forEach(hostId => {
                        const list = s.materials[hostId];
                        // FIXED: Only remove from material lists if the card is NOT being moved as a material.
                        // This prevents Xyz materials from being deleted immediately after they are attached.
                        if (list.includes(cId) && toZone !== 'MATERIAL') {
                            newMaterials[hostId] = list.filter(m => m !== cId);
                        } else {
                            newMaterials[hostId] = list;
                        }
                        // If Host is the one being moved? Materials stay with it usually unless rule says otherwise.
                        // Xyz Summon logic handles transfer (deleting old host entry).
                        // MoveCard logic: If Host moves (e.g. to GY), materials go to GY.
                        // But that is 'Recursive' logic not implemented in 'removeFromSource'.
                        // 'removeFromSource' just removes 'cId' from wherever it is.
                        // If 'cId' is a Host, it is removed from Zones. Its materials remain in map?
                        // Yes, they become 'orphaned' in map technically until something clears them.
                        // Ideally we should clear materials of cId if it leaves field?
                        // For now, let's just ensure cId is removed FROM materials lists if it WAS a material.
                    });

                    return {
                        deck: newDeck,
                        hand: newHand,
                        graveyard: newGrave,
                        banished: newBanished,
                        extraDeck: newExtra,
                        monsterZones: newMZ,
                        spellTrapZones: newSTZ,
                        fieldZone: newFZ,
                        extraMonsterZones: newEMZ,
                        materials: newMaterials // Update materials
                    };
                };

                // Detect Source Zone
                // let fromZone: ZoneType = 'DECK'; // Default - now passed as param
                // Check Materials Map for Source
                // IMPORTANT: FIX for Material Detachment
                // We need to know if cardId is in ANY list in Object.values(materials)
                // AND we need to know WHICH host it belongs to if we want to remove it properly?
                // Actually removeFromSource logic below just filters all material lists.
                // But we need to set 'fromZone' correctly for triggers.
                const isMaterial = Object.values(state.materials).some(mats => mats.includes(cardId));

                if (!fromLocation) {
                    fromLocation = determinedFromLocation;
                }

                // Suppress log if moving within field-related zones during drag
                const fieldZones = ['MONSTER_ZONE', 'EXTRA_MONSTER_ZONE', 'SPELL_TRAP_ZONE', 'FIELD_ZONE'];
                const isFromField = fieldZones.includes(fromLocation);
                const isToField = fieldZones.includes(toZone);
                const skipLogging = isDragging && isFromField && isToField;

                const leavingField = isFromField && !isToField;


                // Redirect to Banished if BANISH_ON_LEAVE flag is set
                if (['MONSTER_ZONE', 'SPELL_TRAP_ZONE', 'FIELD_ZONE', 'EXTRA_MONSTER_ZONE'].includes(fromLocation) &&
                    !['MONSTER_ZONE', 'SPELL_TRAP_ZONE', 'FIELD_ZONE', 'EXTRA_MONSTER_ZONE'].includes(toZone)) {
                    // Fix: Check state.cardFlags explicitly (transient flags)
                    // Added: toZone !== 'MATERIAL' to prevent banishment when used as Xyz Material
                    if (state.cardFlags[cardId]?.includes('BANISH_ON_LEAVE') && toZone !== 'MATERIAL') {
                        toZone = 'BANISHED';
                    }
                }

                const cleanState = removeFromSource(state, cardId);
                let newState: GameState = { ...state, ...cleanState };

                // Always remove from triggerCandidates when moving (Absolute Cleanup)
                newState.triggerCandidates = newState.triggerCandidates.filter(id => id !== cardId);

                // Clear from_material flag upon moving
                if (newState.cardFlags[cardId]) {
                    newState.cardFlags[cardId] = newState.cardFlags[cardId].filter(f => f !== 'from_material');
                }

                if (isNormalSummon) {
                    newState.normalSummonUsed = true;
                }

                let logMsg = ''; // Reset, we will construct localized log below
                let actualDestination = toZone; // Track actual destination (may differ for P-Rule)
                if (isNormalSummon) { } // Handled below using localized format

                // Clean Flags if leaving Field/P-Zone?
                // Zero Machinex Rule: Resets if "that Zero Machinex leaves the field".
                // Actually if it moves anywhere else (GY, Hand, Deck), flags should clear.
                // We clear flags for ANY move to ensure state cleanliness only if simulating "New Card".
                // But if it moves P-Zone -> Monster Zone (SS), does it keep flag? No, different context.
                // Flags are generally transient to the current existence on field.
                // So clear flags on any move.
                // Clean Flags if leaving Field/P-Zone
                const currentFlags = state.cardFlags;
                if (currentFlags[cardId]) {
                    const newFlags = { ...currentFlags };
                    const isMovingToField = ['MONSTER_ZONE', 'SPELL_TRAP_ZONE', 'FIELD_ZONE', 'EXTRA_MONSTER_ZONE'].includes(toZone);
                    if (isMovingToField) {
                        newFlags[cardId] = (currentFlags[cardId] || []).filter((f: string) => f === 'isHarmoniaPlaced');
                        if (newFlags[cardId].length === 0) {
                            delete newFlags[cardId];
                        }
                    } else {
                        delete newFlags[cardId];
                    }
                    newState.cardFlags = newFlags;
                }

                // Apply Summon Variant Flags (e.g. Pendulum Summon)
                if (summonVariant === 'PENDULUM') {
                    const flags = newState.cardFlags || {};
                    const idFlags = flags[cardId] || []; // Should be empty after delete, but safe check
                    newState.cardFlags = {
                        ...flags,
                        [cardId]: [...idFlags, 'isPendulumSummoned']
                    };
                }

                // Status Reset (Level/ATK/DEF) if leaving field
                if (leavingField) {
                    const currentModifiers = { ...state.cardPropertyModifiers };
                    if (currentModifiers[cardId]) {
                        const newModifiers = { ...currentModifiers };
                        delete newModifiers[cardId];
                        newState.cardPropertyModifiers = newModifiers;
                    }
                }

                // Helper: Is Extra Deck Monster Type?
                const isExtraDeckType = (c: Card) => {
                    const st = c.subType || '';
                    return st.includes('FUSION') || st.includes('SYNCHRO') || st.includes('XYZ') || st.includes('LINK');
                    // Note: Main Deck Pendulums are NOT Extra Deck Type here. They go to Hand/Deck normally.
                };

                // Add to destination
                switch (toZone) {
                    case 'HAND':
                        if (isExtraDeckType(card)) {
                            // Redirect to Extra Deck (Face-Down)
                            // "Return to Extra Deck" rule.
                            newState.extraDeck = sortExtraDeck([...newState.extraDeck, cardId], state.cards);
                            actualDestination = 'EXTRA_DECK';

                            // Ensure Face-Down
                            if (card.faceUp) {
                                const newCards = { ...state.cards, [cardId]: { ...card, faceUp: false } };
                                newState.cards = newCards;
                            }
                        } else {
                            // Normal
                            // Reset faceUp if present (e.g. valid P-Monster returned from field to hand)
                            if (card.faceUp) {
                                const newCards = { ...state.cards, [cardId]: { ...card, faceUp: false } };
                                newState.cards = newCards;
                            }
                            newState.hand = [...newState.hand, cardId];
                        }
                        break;
                    case 'DECK':
                        if (isExtraDeckType(card)) {
                            // Redirect to Extra Deck (Face-Down)
                            newState.extraDeck = sortExtraDeck([...newState.extraDeck, cardId], state.cards);
                            actualDestination = 'EXTRA_DECK';

                            if (card.faceUp) {
                                const newCards = { ...state.cards, [cardId]: { ...card, faceUp: false } };
                                newState.cards = newCards;
                            }
                        } else {
                            // Normal
                            if (card.faceUp) {
                                const newCards = { ...state.cards, [cardId]: { ...card, faceUp: false } };
                                newState.cards = newCards;
                            }
                            newState.deck = [cardId, ...newState.deck]; // Top of deck is index 0
                        }
                        break;
                    case 'GRAVEYARD':
                        // Rule: Block Banished -> GY drag-drop (Redundant check for certainty)
                        if (fromLocation === 'BANISHED' && isDragging) {
                            return { ...state, logs: [formatLog('log_error_condition'), ...state.logs] };
                        }

                        // P-Rule: If P-Monster from Field, go to Extra Deck face-up.
                        // Exception: Xyz Material
                        const isPendulum = card.subType?.includes('PENDULUM');
                        const wasOnField = isFromField;
                        const isMaterialFrom = fromLocation === 'MATERIAL';

                        if (isPendulum && wasOnField && !isMaterialFrom) {
                            // Set Face-Up
                            const newCards = { ...state.cards, [cardId]: { ...card, faceUp: true } };
                            newState.cards = newCards;
                            newState.extraDeck = sortExtraDeck([...newState.extraDeck, cardId], newCards);
                            actualDestination = 'EXTRA_DECK'; // P-Rule redirect
                        } else {
                            // Reset Face-Up (enter GY Face-Up technically, but property mainly relevant for EX)
                            if (card.faceUp) {
                                const newCards = { ...state.cards, [cardId]: { ...card, faceUp: false } };
                                newState.cards = newCards;
                            }
                            newState.graveyard = [...newState.graveyard, cardId];
                        }

                        break;
                    case 'BANISHED':
                        // Reset Face-Up (Banished cards are face-up usually, but we don't track it yet unless facedown banish)
                        if (card.faceUp) {
                            const newCards = { ...state.cards, [cardId]: { ...card, faceUp: false } };
                            newState.cards = newCards;
                        }
                        newState.banished = [...newState.banished, cardId];
                        break;
                    case 'EXTRA_DECK':
                        // Direct Move to Extra Deck.
                        // If it's a Main Deck P-Monster, it's always Face-Up?
                        // If it's a Hybrid (Fusion/Synchro/Xyz/Link):
                        //   - If bounced to hand -> returns to Extra Deck (Face-Down).
                        //   - If explicit effect says "add to Extra Deck face-up", use Face-Up.
                        // Context: 'moveCard' is generic.
                        // Assumption: If 'faceUp' property isn't explicitly passed in args (we don't have it yet),
                        // we should default to Face-Down (false) for standard returns, 
                        // BUT if it's already Face-Up (e.g. from Field P-Rule above), it's handled.
                        // This block is for DIRECT target to EXTRA_DECK.
                        // Scale Surveyor (c014) effect moves itself to EX Deck Face-Up?
                        // Check c014 logic later.
                        // For now, reset to Face-Down by default unless it's a Main Deck P-Monster?
                        // Main Deck P-Monsters can only be in EX Deck Face-Up.
                        const isMainDeckP = card.subType?.includes('PENDULUM') && !['FUSION', 'SYNCHRO', 'XYZ', 'LINK'].some(t => card.subType?.includes(t));
                        const isPendulumAny = card.subType?.includes('PENDULUM');

                        let newFaceUpState = false;
                        if (summonVariant === 'SURVEYOR_BOUNCE') {
                            newFaceUpState = false;
                            if (card.cardId === 'c032') {
                                newState.turnEffectUsage = {
                                    ...newState.turnEffectUsage,
                                    c032_cannot_summon: 1
                                };
                            }
                        } else if (isMainDeckP) {
                            newFaceUpState = true;
                        } else if (isPendulumAny && isFromField) {
                            // Hybrid Pendulum moving from Field -> Extra Deck (Face-Up)
                            // This covers rules where they are placed in EX Deck face-up.
                            newFaceUpState = true;
                        }

                        // If we want to support "Add to Extra Deck Face-Up" for hybrids, we might need a flag.
                        // But relying on existing 'faceUp' state might be flakey if it wasn't set.
                        // Let's rely on card type for Main Deck Ps.
                        // For Hybrids, they default to Face-Down unless context sets it?
                        // If we move from Field to Extra Deck directly (not via GY redirect), is that possible?
                        // "Return to Extra Deck" effects.

                        const newCardsEX = { ...state.cards, [cardId]: { ...card, faceUp: newFaceUpState } };
                        newState.cards = newCardsEX;
                        newState.extraDeck = sortExtraDeck([...newState.extraDeck, cardId], newCardsEX);
                        break;
                    case 'MONSTER_ZONE':
                        if (typeof toIndex === 'number' && toIndex >= 0 && toIndex < 5) {
                            // Check occupancy handling
                            if (newState.monsterZones[toIndex] !== null) {
                                // Previously: Overwrite.
                                // New Rule: Prevent stacking unless Xyz.
                                // Since we don't have Xyz Logic in Drag-Drop yet, we just BLOCK.
                                // The user can use effects to Xyz.
                                const msg = formatLog('log_error_zone');
                                return { ...state, logs: [msg, ...state.logs] };
                            }
                            newState.monsterZones[toIndex] = cardId;
                            // Track Summon Count for Nibiru
                            if (isNormalSummon || isSpecialSummon) {
                                newState.summonCount = (state.summonCount || 0) + 1;
                            }
                        }
                        break;
                    case 'SPELL_TRAP_ZONE':
                        if (typeof toIndex === 'number' && toIndex >= 0 && toIndex < 5) {
                            // Restriction Check: Monsters in S/T
                            if (card.type === 'MONSTER') {
                                if (!card.subType?.includes('PENDULUM')) {
                                    // STRICT CHECK: No non-Pendulum monsters in S/T Zone.
                                    // User Report: Solomon (Xyz) was able to go there.
                                    // This block prevents it.
                                    return state;
                                }
                                // Pendulum Monsters -> Only P-Zones (0 and 4)
                                // User Requirement: P-Zone is S/T 1 and S/T 5. (Indices 0 and 4).
                                if (toIndex !== 0 && toIndex !== 4) {
                                    const msg = formatLog('log_error_condition');
                                    return { ...state, logs: [msg, ...state.logs] };
                                }
                            }

                            if (newState.spellTrapZones[toIndex] !== null) {
                                return { ...state, logs: [formatLog('log_error_zone_occupied'), ...state.logs] };
                            }
                            if (newState.spellTrapZones[toIndex] !== null) {
                                return { ...state, logs: [formatLog('log_error_zone_occupied'), ...state.logs] };
                            }
                            newState.spellTrapZones[toIndex] = cardId;
                        }
                        break;
                    case 'EXTRA_MONSTER_ZONE':
                        if (typeof toIndex === 'number' && (toIndex === 0 || toIndex === 1)) {
                            if (newState.extraMonsterZones[toIndex] !== null) {
                                // Check stacking? Normally no.
                                const msg = formatLog('log_error_zone');
                                return { ...state, logs: [msg, ...state.logs] };
                            }
                            newState.extraMonsterZones[toIndex] = cardId;
                            // Track Summon Count for Nibiru
                            if (isNormalSummon || isSpecialSummon) {
                                newState.summonCount = (state.summonCount || 0) + 1;
                            }
                        }
                        break;
                    case 'FIELD_ZONE':
                        if (state.fieldZone && state.fieldZone !== cardId) {
                            newState.graveyard = [...newState.graveyard, state.fieldZone];
                        }
                        newState.fieldZone = cardId;
                        break;
                    // ... Handle others
                }

                // --- DROLL & LOCK BIRD AUTO-TRIGGER ---
                // If a card moves from DECK to HAND, check if Droll is enabled
                if (toZone === 'HAND' && determinedFromLocation === 'DECK' && !isExtraDeckType(card)) {
                    const drollState = get();
                    if (drollState.drollSimulationEnabled && !drollState.drollUsed && !drollState.drollActive) {
                        // Auto-trigger: show cut-in and apply lock
                        setTimeout(() => {
                            useGameStore.setState({ drollActive: true, drollUsed: true, showDrollCutIn: true });
                            get().addLog(formatLog('log_droll_triggered'));
                            get().pushHistory(true);
                            setTimeout(() => {
                                useGameStore.setState({ showDrollCutIn: false });
                            }, 1333);
                        }, 300); // Slight delay so the card move resolves first
                    }
                }

                // -- AUTO EFFECT PROCESSING CHECK --
                // Trigger effects if moved to Field, Graveyard, or Extra Deck
                // Trigger effects if moved to Field, Graveyard, or Extra Deck
                // User Request: P-Zone (S/T Zone) does NOT auto-trigger. Ignition.
                const shouldTrigger = ['MONSTER_ZONE', 'EXTRA_MONSTER_ZONE', 'FIELD_ZONE', 'GRAVEYARD', 'EXTRA_DECK'].includes(toZone);


                const nextState = {
                    ...state,
                    ...newState,
                    logs: [] // Will be populated in final block
                };

                // --- MATERIAL DETACHMENT LOGIC ---
                // If a card leaves the field, detach its materials to GY
                const hasMaterials = state.materials[cardId] && state.materials[cardId].length > 0;

                let materialUpdates = {};
                if (hasMaterials && leavingField) {
                    // We need to move materials to Graveyard.
                    // Since we are inside 'set', we can update state directly (GY + remove from materials prop).
                    // However, 'removeFromSource' helper logic keeps materials 'orphaned' usually.
                    // We should actively clean them.
                    const materialsToDetach = state.materials[cardId];
                    detachedMaterials = materialsToDetach;

                    // Add to GY
                    const newGrave = [...newState.graveyard, ...materialsToDetach];
                    newState.graveyard = newGrave;

                    // Mark detached materials with 'from_material' flag to prevent trigger from GY click
                    const newCardFlags = { ...state.cardFlags, ...newState.cardFlags };
                    materialsToDetach.forEach(matId => {
                        if (!newCardFlags[matId]) {
                            newCardFlags[matId] = [];
                        }
                        if (!newCardFlags[matId].includes('from_material')) {
                            newCardFlags[matId] = [...newCardFlags[matId], 'from_material'];
                        }
                    });
                    newState.cardFlags = newCardFlags;

                    // Remove from Materials Map (Delete key)
                    const newMaterialsMap = { ...newState.materials };
                    delete newMaterialsMap[cardId];
                    newState.materials = newMaterialsMap;

                    // Log (Only if not during automated material move)
                    if (!state.isMaterialMove && !state.isLinkSummoningActive) {
                        // Log accumulation handled by final block
                    }
                }

                // --- LEVEL RESET ON LEAVING FIELD ---
                // Reset level modifiers for any monster (e.g., Scale Surveyor c014, Lance Soldier c032, or any DD monster modified by Lance Soldier) when leaving field
                // EXCEPT when used as Xyz material (they'll be attached to the Xyz monster)
                const isUsedAsXyzMaterial = state.isMaterialMove;
                if (leavingField && !isUsedAsXyzMaterial) {
                    const newModifiers = { ...newState.cardPropertyModifiers };
                    if (newModifiers[cardId]) {
                        delete newModifiers[cardId].level;
                        // If no modifiers left, remove the entry entirely
                        if (Object.keys(newModifiers[cardId]).length === 0) {
                            delete newModifiers[cardId];
                        }
                    }
                    newState.cardPropertyModifiers = newModifiers;
                }

                // 2. Machinex (Destruction Check Logic)
                const wasOnField = isFromField;
                const isDestruction = wasOnField && (toZone === 'GRAVEYARD' || (toZone === 'EXTRA_DECK' && fromLocation !== 'MATERIAL'));
                const isUsedAsMaterial = (toZone === 'GRAVEYARD' || toZone === 'EXTRA_DECK') && (state.isLinkSummoningActive || state.isMaterialMove);

                // Zero Machinex (c030) trigger: Trigger if DDD or Dark Contract destroyed by effect
                // Zero Machinex (c030) trigger: Trigger if DDD or Dark Contract destroyed by effect
                const lowerName = card.name ? card.name.toLowerCase() : '';
                // Fix: Usage strictly requires "DDD" or "Dark Contract". "DD" is NOT sufficient.
                const isDDDOrContract = lowerName.includes('ddd') || lowerName.includes('contract') || lowerName.includes('契約書');

                if (isDestruction && !isUsedAsMaterial) {
                    isDestructionEvt = true;
                    if (isDDDOrContract && card.cardId !== 'c030') isDDDOrContractDestroyed = true;
                    if ((card.cardId === 'c029' || card.cardId === 'c035') && (fromLocation === 'MONSTER_ZONE' || fromLocation === 'EXTRA_MONSTER_ZONE')) isArkCrisisDestroyed = true;
                }

                const isCaesar = card.cardId === 'c022' || card.cardId === 'c023';
                const sentToGY = toZone === 'GRAVEYARD' && isFromField;
                if (isCaesar && sentToGY && fromLocation !== 'MATERIAL' && !state.isLinkSummoningActive && !state.isMaterialMove) {
                    isCaesarGraveEvt = true;
                }

                // --- Localized Move Logging Logic ---
                // Construct the appropriate log key and properties based on the destination
                let logKey = '';
                let logParams: any = { card: getCardName(card, state.language), index: (typeof toIndex === 'number' ? toIndex + 1 : 0).toString() };

                // 1. Determine Key
                if (isNormalSummon) {
                    logKey = 'log_ns';
                } else if (actualDestination === 'HAND') {
                    if (determinedFromLocation === 'DECK' && !state.isReplaying) {
                        const isInitialSetup =
                            state.monsterZones.every(z => z === null) &&
                            state.extraMonsterZones.every(z => z === null) &&
                            state.spellTrapZones.every(z => z === null) &&
                            state.fieldZone === null &&
                            state.graveyard.length === 0 &&
                            state.banished.length === 0;

                        if (isInitialSetup) {
                            logKey = 'log_starting_hand';
                        } else {
                            logKey = 'log_search';
                        }
                    } else if (determinedFromLocation === 'HAND') {
                        logKey = ''; // No log for hand reordering
                    } else {
                        logKey = 'log_move_to_hand';
                    }
                } else if (actualDestination === 'DECK') {
                    logKey = 'log_move_to_deck_top';
                } else if (actualDestination === 'GRAVEYARD') {
                    logKey = 'log_move_to_gy';
                } else if (actualDestination === 'BANISHED') {
                    logKey = 'log_move_to_banish';
                } else if (actualDestination === 'EXTRA_DECK') {
                    logKey = 'log_move_to_ex';
                } else if (actualDestination === 'MONSTER_ZONE' || actualDestination === 'EXTRA_MONSTER_ZONE') {
                    if (isNormalSummon) {
                        logKey = 'log_ns';
                    } else if (isSpecialSummon) {
                        const variant = summonVariant?.toLowerCase();
                        const sub = card.subType?.toUpperCase() || '';
                        const isFusion = (variant === 'fusion' || (variant?.startsWith('mats:') && sub.includes('FUSION'))) && card.cardId !== 'c029';
                        const isSynchro = variant === 'synchro' || (variant?.startsWith('mats:') && sub.includes('SYNCHRO'));
                        const isXyz = variant === 'xyz' || (variant?.startsWith('mats:') && sub.includes('XYZ'));
                        const isLink = variant === 'link' || variant?.startsWith('link:') || (variant?.startsWith('mats:') && sub.includes('LINK'));

                        if (isFusion) logKey = actualDestination === 'EXTRA_MONSTER_ZONE' ? 'log_fusion_summon_to_emz' : 'log_fusion_summon_to_mz';
                        else if (isSynchro) logKey = actualDestination === 'EXTRA_MONSTER_ZONE' ? 'log_synchro_summon_to_emz' : 'log_synchro_summon_to_mz';
                        else if (isXyz) logKey = actualDestination === 'EXTRA_MONSTER_ZONE' ? 'log_xyz_summon_to_emz' : 'log_xyz_summon_to_mz';
                        else if (isLink) logKey = actualDestination === 'EXTRA_MONSTER_ZONE' ? 'log_link_summon_to_emz' : 'log_link_summon_to_mz';
                        else logKey = actualDestination === 'EXTRA_MONSTER_ZONE' ? 'log_sp_summon_to_emz' : 'log_sp_summon_to_mz';
                    } else {
                        logKey = actualDestination === 'EXTRA_MONSTER_ZONE' ? 'log_move_to_emz' : 'log_move_to_mz';
                    }
                } else if (actualDestination === 'SPELL_TRAP_ZONE') {
                    const isPendulum = card.subType?.toUpperCase().includes('PENDULUM');
                    const isPZone = toIndex === 0 || toIndex === 4;
                    const isTrap = card.type === 'TRAP';
                    if (isPendulum && isPZone) {
                        logKey = 'log_pendulum_setting';
                    } else if (isTrap && determinedFromLocation === 'HAND') {
                        logKey = 'log_set_card';
                    } else {
                        logKey = 'log_move_to_stz';
                    }
                } else if (actualDestination === 'FIELD_ZONE') {
                    // Start of Change: Added logging for Field Zone
                    logKey = 'log_place_card'; // Reusing generic place log or create new one? 'log_move_to_stz' has index.
                    // Let's use 'log_move_to_stz' for consistency or 'log_activate_spell'?
                    // But 'moveCard' is generic.
                    // 'log_move_to_stz' expects {index}. FIELD_ZONE has no index usually displayed 1-5?
                    // Let's use 'log_activate_spell' if it's face-up? We don't track face-up/down in moveCard args yet.
                    // Let's use a generic 'log_place_card' for Field Zone if defined, or 'log_set' if set?
                    // LOCALE_JA has 'log_place_card': '{card}をPゾーンに置きました。' -> Specific to P-Zone?
                    // Let's use 'log_move_to_hand' style but for Field.
                    // Actually, let's just use 'log_activate_spell' assuming it's activation given the context of this sim (mostly open state).
                    // Or better, define 'log_move_to_field_zone'.
                    // For now, let's use 'log_move_to_stz' but with index 'Field'?
                    // No, {index} expects number string.
                    // Let's use `log_activate_spell` (発動しました).
                    // Wait, c001 is Continuous Spell.
                    logKey = 'log_activate_spell';
                }
                // End of Change

                // 2. Append Warnings/Extras
                // In Japanese/Localized, we might want to just append strings similarly?
                // The current Localization structure for keys implies full sentences.
                // We should append the warnings AFTER the main sentence.
                // logWarnings is now a string of localized warnings (or empty).

                let combinedLog = formatLog(logKey, logParams);

                if (summonVariant && !state.isReplaying) {
                    let rawVariant = summonVariant;
                    let suffix = '';
                    if (rawVariant.includes(':') && !rawVariant.startsWith('link:') && !rawVariant.startsWith('mats:')) {
                        const idx = rawVariant.lastIndexOf(':');
                        suffix = rawVariant.substring(idx + 1);
                        rawVariant = rawVariant.substring(0, idx);
                    } else if ((rawVariant.startsWith('link:') || rawVariant.startsWith('mats:')) && rawVariant.split(':').length > 2) {
                        const lastColon = rawVariant.lastIndexOf(':');
                        suffix = rawVariant.substring(lastColon + 1);
                        rawVariant = rawVariant.substring(0, lastColon);
                    }

                    const materials = rawVariant.startsWith('link:') ? rawVariant.replace('link:', '') : (rawVariant.startsWith('mats:') ? rawVariant.replace('mats:', '') : null);
                    if (materials) {
                        const isJA = state.language === 'ja';
                        let suffixStr = '';
                        if (suffix === 'swamp') {
                            suffixStr = isJA ? '：魔神王効果' : ': Swamp effect';
                        }
                        combinedLog += isJA ? `（${materials}${suffixStr}）` : ` (${materials}${suffixStr})`;
                    }
                    if ((summonVariant.startsWith('FUSION') || (summonVariant.startsWith('mats:') && card.subType?.toUpperCase().includes('FUSION'))) && card.cardId !== 'c029') {
                        combinedLog = combinedLog.replace('を特殊召喚', 'を融合召喚');
                    } else if (summonVariant.startsWith('SYNCHRO') || (summonVariant.startsWith('mats:') && card.subType?.toUpperCase().includes('SYNCHRO'))) {
                        combinedLog = combinedLog.replace('を特殊召喚', 'をS召喚');
                    } else if (summonVariant.startsWith('XYZ') || (summonVariant.startsWith('mats:') && card.subType?.toUpperCase().includes('XYZ'))) {
                        combinedLog = combinedLog.replace('を特殊召喚', 'をX召喚');
                    } else if (summonVariant.startsWith('LINK') || (summonVariant && summonVariant.toLowerCase().startsWith('link:')) || (summonVariant.startsWith('mats:') && card.subType?.toUpperCase().includes('LINK'))) {
                        combinedLog = combinedLog.replace('を特殊召喚', 'をリンク召喚');
                    }
                }

                if (logWarnings) combinedLog += logWarnings;

                // Materials detached warning
                if (hasMaterials && leavingField && !state.isMaterialMove && !state.isLinkSummoningActive) {
                    combinedLog += ` ${formatLog('log_materials_detached')}`;
                }

                if (skipLog) {
                    console.log(`[moveCard DEBUG] Skipping log for ${cardId} to ${toZone} because skipLog is true.`);
                }
                if (suppressTrigger) {
                    console.log(`[moveCard DEBUG] suppressTrigger is true for ${cardId}, but we no longer skip its log here.`);
                }

                const isTargetContractForLogSuppression = ['c005', 'c006', 'c034', 'c036', 'c043'].includes(card.cardId || '');
                const shouldSuppressLog = isTargetContractForLogSuppression && determinedFromLocation === 'HAND' && actualDestination === 'SPELL_TRAP_ZONE';

                const errorLogStr = formatLog('log_error_condition');
                const materialLogStr = formatLog('log_error_material');
                const arcCrisisFailLogStr = formatLog('log_arc_crisis_fail');
                const returnFromJumpLogStr = formatLog('log_return_from_jump');
                const alreadyAtStepLogStr = formatLog('log_sys_already_at_step');
                const stateNotFoundLogStr = formatLog('log_sys_state_not_found');
                const undoEmptyLogStr = formatLog('log_undo_empty');
                const hoptSuffix = 'の効果は既に使用されています（ターン1回）';

                const filteredLogs = state.logs.filter(l => {
                    const isError = l === errorLogStr || l === materialLogStr || l === arcCrisisFailLogStr;
                    const isSystem = l === returnFromJumpLogStr || l === alreadyAtStepLogStr || l === stateNotFoundLogStr || l === undoEmptyLogStr || (l.startsWith('ログ #') && l.endsWith('へジャンプ'));
                    const isHopt = l.includes(hoptSuffix);
                    return !isError && !isSystem && !isHopt;
                });
                const logs = (skipLogging || state.isMaterialMove || skipLog || !logKey || shouldSuppressLog) ? filteredLogs : [combinedLog, ...filteredLogs];

                return {
                    ...nextState,
                    ...newState,
                    logs
                };
            });

            // Trigger Generic EFFECT_LOGIC for the moved card (Async/Post-State Update)
            const s = get();

            // --- DEFERRED TRIGGER PROCESSING ---
            if (isDestructionEvt) {
                const movedCard = s.cards[cardId];
                // Machinex Trigger
                if (isDDDOrContractDestroyed && s.lastEffectSourceId) {
                    const usage = s.turnEffectUsage['c030_ss_reaction'] || 0;
                    if (usage < 1) {
                        s.extraDeck.forEach(edId => {
                            const edCard = s.cards[edId];
                            if (edCard.cardId === 'c030' && (s.turnEffectUsage['c030_ss_reaction'] || 0) < 1) {
                                const logic: any = EFFECT_LOGIC;
                                if (logic['c030_reaction']) {
                                    const executeTrigger = () => {
                                        const freshState = useGameStore.getState();
                                        if ((freshState.turnEffectUsage['c030_ss_reaction'] || 0) < 1) {
                                            logic['c030_reaction'](freshState, edId);
                                        }
                                    };
                                    
                                    if (s.isBatching) {
                                        useGameStore.setState(prev => ({
                                            pendingEffects: [...prev.pendingEffects, executeTrigger]
                                        }));
                                    } else {
                                        executeTrigger();
                                    }
                                }
                            }
                        });
                    }
                }
                // Ark Crisis / Bright Armageddon P-Zone Placement
                if (isArkCrisisDestroyed) {
                    const executeArkCrisis = () => {
                        const freshState = useGameStore.getState();
                        const pZones = [0, 4];
                        const availablePZone = pZones.find(idx => freshState.spellTrapZones[idx] === null);
                        if (availablePZone !== undefined) {
                            const displayName = movedCard.cardId === 'c029'
                                ? 'アーククライシス'
                                : (movedCard.cardId === 'c035' ? '白アーマゲドン' : getCardName(movedCard, freshState.language));
                            freshState.startEffectSelection(
                                formatLog('prompt_activate_effect', { name: displayName }),
                                [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                                (choice) => {
                                    if (choice === 'yes') {
                                        get().moveCard(cardId, 'SPELL_TRAP_ZONE', availablePZone, undefined, false, true, undefined, true, true);
                                        const logKey = movedCard.cardId === 'c029'
                                            ? 'log_arc_crisis_place_pzone'
                                            : (movedCard.cardId === 'c035' ? 'log_c035_place_pzone' : 'log_place_card');
                                        get().addLog(formatLog(logKey, { card: displayName }));
                                        get().pushHistory(true);
                                    }
                                },
                                false,
                                cardId
                            );
                        }
                    };

                    if (s.isBatching) {
                        useGameStore.setState(prev => ({
                            pendingEffects: [...prev.pendingEffects, executeArkCrisis]
                        }));
                    } else {
                        executeArkCrisis();
                    }
                }
            }
            // Caesar GY Trigger
            if (isCaesarGraveEvt) {
                const movedCard = s.cards[cardId];
                s.startEffectSelection(
                    formatLog('prompt_activate_effect', { name: getCardName(movedCard, s.language) }),
                    [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                    (choice) => {
                        if (choice === 'yes') {
                            const ss = get();
                            ss.startSearch(
                                (c: Card) => c.name.includes('Dark Contract') || c.name.includes('契約書'),
                                (foundId: string) => {
                                    const sss = get();
                                    sss.moveCard(foundId, 'HAND');
                                    // Log handled by moveCard
                                },
                                formatLog('prompt_contract_search'),
                                ss.deck
                            );
                        }
                    },
                    true,
                    cardId
                );
            }

            // --- DETACHED MATERIALS TRANSITION LOGIC ---
            // Trigger effects for cards that were detached and sent to GY
            if (detachedMaterials.length > 0) {
                detachedMaterials.forEach(matId => {
                    const matDef = s.cards[matId];
                    if (matDef && EFFECT_LOGIC[matDef.cardId]) {
                        // Check for "Sent to GY" triggers regardless of being a material
                        // We pass 'MATERIAL' as fromLocation to satisfy truthy check in triggers like c014
                        const logic = EFFECT_LOGIC[matDef.cardId];

                        // Scale Surveyor (c014) Explicit Check:
                        // "If sent to GY/Extra". Logic checks fromLocation truthiness.
                        // We use the same 'pendingEffects' batching if needed, but since this is usually 'after' the main move,
                        // we can just execute or queue.
                        // Note: If multiples, they queue up via startEffectSelection/modalQueue.

                        // We specifically target known cards that trigger from GY even if material
                        const triggersFromMaterial = ['c014', 'c021'];
                        if (triggersFromMaterial.includes(matDef.cardId)) {
                            // Use 'MATERIAL' as location signature
                            logic(s, matId, 'MATERIAL');
                        }
                    }
                });
            }


            // --- VISUAL CUE LOGIC (Genghis/Ragnarok) ---
            // --- VISUAL CUE LOGIC (Genghis/Ragnarok) ---
            // Determine if Normal Summon occurred (re-derived since local var inside set() is inaccessible)
            // Note: startState is the state BEFORE the move.
            const isNormalSummonTrigger = toZone === 'MONSTER_ZONE' && determinedFromLocation === 'HAND' && !isSpecialSummon && !startState.normalSummonUsed;

            if (isSpecialSummon || isNormalSummonTrigger) {
                const movedCard = s.cards[cardId];
                if (movedCard && movedCard.name.includes('DD')) {
                    const candidates: string[] = [];
                    // Check Genghis (c007, c019) in Monster Zones & EMZ
                    [...s.monsterZones, ...s.extraMonsterZones].forEach(mid => {
                        if (!mid) return;
                        // Skip if the card is currently overlayed as an Xyz material to prevent incorrect triggers (e.g. Temujin c019)
                        const isUnderOther = Object.values(s.materials).some(mats => mats.includes(mid));
                        if (isUnderOther) return;
                        if (s.materials[cardId]?.includes(mid)) return;

                        if (isCardNegated(s, mid)) return; // Skip if negated
                        const card = s.cards[mid];
                        if (card.cardId === 'c007') {
                            // Flame King Genghis: Special Summon Only
                            if (!isSpecialSummon) return;

                            const optKey = `${card.name}_opt`;
                            if (mid !== cardId && !s.turnEffectUsage[optKey] && s.graveyard.some(g => s.cards[g].name.includes('DD') && s.cards[g].type === 'MONSTER')) {
                                candidates.push(mid);
                            }
                        } else if (card.cardId === 'c019' || card.cardId === 'c041') {
                            // High King Genghis or Executive Alexander: Normal OR Special Summon
                            // (Condition is handled by outer if)

                            const optKey = `${card.name}_opt`;
                            if (mid !== cardId && !s.turnEffectUsage[optKey] && s.graveyard.some(g => s.cards[g].name.includes('DD') && s.cards[g].type === 'MONSTER')) {
                                candidates.push(mid);
                            }
                        }

                        // Check Ragnarok (c008) in Monster Zones & EMZ
                        if (card.cardId === 'c008') {
                            const name = card.name;
                            if (mid === cardId) {
                                // Summon Effect (c008) - Own Summon (Normal or Special usually? No, "If this card is Normal or Special Summoned")
                                // Wait, Ragnarok is: "If this card is Normal or Special Summoned".
                                // Existing logic was checking `isSpecialSummon` only?
                                // Let's check card text for c008. "If this card is Normal or Special Summoned".
                                // So we should allow NS for Ragnarok too!
                                if (!s.turnEffectUsage[`${name}_summon_opt`] && s.graveyard.some(g => s.cards[g].name.includes('DDD') && s.cards[g].type === 'MONSTER')) {
                                    candidates.push(mid);
                                }
                            }
                        }
                    });

                    // Check Ragnarok (c008) in P-Zones (Effect: If another DD is SS)
                    [0, 4].forEach(pid => {
                        const mid = s.spellTrapZones[pid];
                        if (mid && s.cards[mid].cardId === 'c008') {
                            if (isCardNegated(s, mid)) return; // Skip if negated
                            const name = s.cards[mid].name;
                            if (cardId !== mid) { // Another DD
                                if (!s.turnEffectUsage[`${name}_peffect_opt`] && s.graveyard.some(g => s.cards[g].name.includes('DD'))) {
                                    candidates.push(mid);
                                }
                            }
                        }
                    });

                    if (candidates.length > 0) {
                        useGameStore.setState(prev => ({ triggerCandidates: [...prev.triggerCandidates, ...candidates] }));
                    } else {
                        // Debug log if needed
                        // console.log('No trigger candidates found for Genghis/Ragnarok.');
                    }
                }
            }

            const movedCardDef = s.cards[cardId];
            if (movedCardDef && EFFECT_LOGIC[movedCardDef.cardId]) {
                const cid = movedCardDef.cardId;
                const hoptExempt = ['c021', 'c012', 'c009', 'c027']; // Tell, Count Surveyor, Copernicus, and Alfred manage own HOPT
                const usage = s.turnEffectUsage[cid] || 0;

                // Recalculate isUsedAsMaterial for scope access
                const isUsedAsMaterialForLogic = (toZone === 'GRAVEYARD' || toZone === 'EXTRA_DECK') && (s.isLinkSummoningActive || s.isMaterialMove);

                if (hoptExempt.includes(cid) || usage < 1) {
                    const finalLoc = determinedFromLocation;

                    if (state.isBatching) {
                        useGameStore.setState(prev => ({
                            pendingEffects: [...prev.pendingEffects, () => {
                                (EFFECT_LOGIC as any)[cid](get(), cardId, finalLoc, summonVariant, isUsedAsMaterialForLogic);
                            }]
                        }));
                    } else {
                        (EFFECT_LOGIC as any)[cid](get(), cardId, finalLoc, summonVariant, isUsedAsMaterialForLogic);
                    }
                }
            } else {
                // Triggers usually don't log HOPT failure to avoid noise
            }
        } finally {
            if (!wasBatching) {
                get().processPendingEffects();
                get().processUiQueue();
                useGameStore.setState({ isBatching: false, isLinkSummoningActive: false, lastEffectSourceId: null });
                const afterState = get();
                const isModalOpen = afterState.effectSelectionState.isOpen || afterState.targetingState.isOpen || afterState.searchState.isOpen || afterState.zoneSelectionState.isOpen;
                if (isModalOpen && !afterState.isHistoryBatching && !afterState.isMaterialMove && !suppressHistoryPush && !skipLog && afterState.logs.length > startState.logs.length) {
                    const lastSnap = afterState.history[afterState.history.length - 1];
                    const lastSnapLogCount = lastSnap ? (lastSnap.logs ? lastSnap.logs.length : (lastSnap.logCount ?? 0)) : -1;
                    if (afterState.logs.length > lastSnapLogCount) {
                        get().pushHistory(true);
                    }
                }
            }
        }
    },

    addTurnEffectUsage: (usageKey, highlightCardId) => {
        get().pushHistory();
        set((state) => {
            const current = state.turnEffectUsage[usageKey] || 0;
            return {
                turnEffectUsage: {
                    ...state.turnEffectUsage,
                    [usageKey]: current + 1
                },
                // Highlight for Replay: Prefer highlightCardId (instance ID), 
                // fallback to usageKey if it looks like a cardId (e.g. 'c012'),
                // or keep existing activeEffectCardId set by activateEffect / startEffectSelection
                activeEffectCardId: highlightCardId || (usageKey.startsWith('c') && !usageKey.includes('_') ? usageKey : state.activeEffectCardId)
            };
        });
    },

    addLog: (message) => set((state) => {
        const errorLogStr = formatLog('log_error_condition');
        const materialLogStr = formatLog('log_error_material');
        const arcCrisisFailLogStr = formatLog('log_arc_crisis_fail');
        const returnFromJumpLogStr = formatLog('log_return_from_jump');
        const alreadyAtStepLogStr = formatLog('log_sys_already_at_step');
        const stateNotFoundLogStr = formatLog('log_sys_state_not_found');
        const undoEmptyLogStr = formatLog('log_undo_empty');
        const hoptSuffix = 'の効果は既に使用されています（ターン1回）';
        // Remove all "transient" (unnumbered) logs when adding ANY new log
        const filteredLogs = state.logs.filter(l => {
            const isError = l === errorLogStr || l === materialLogStr || l === arcCrisisFailLogStr;
            const isSystem = l === returnFromJumpLogStr || l === alreadyAtStepLogStr || l === stateNotFoundLogStr || l === undoEmptyLogStr || (l.startsWith('ログ #') && l.endsWith('へジャンプ'));
            const isHopt = l.includes(hoptSuffix);
            // Starting hand logs (startsWith '初動：') are now persistent (not filtered out)
            return !isError && !isSystem && !isHopt;
        });
        return { logs: [message, ...filteredLogs] };
    }),

    setDragState: (isDragging, id) => set({ isDragging, activeDragId: id }),

    startSearch: (filter, onSelect, prompt, sourceList, onCancel, cancelLabel) => {
        set({ isEffectActivated: true });

        const execute = () => {
            useGameStore.setState({
                searchState: {
                    isOpen: true,
                    filter: filter,
                    onSelect: (id) => {
                        useGameStore.setState({ searchState: { isOpen: false, filter: null, onSelect: null, onCancel: null, cancelLabel: undefined, prompt: undefined, source: undefined } });
                        onSelect(id);
                        get().processUiQueue();
                    },
                    onCancel: onCancel || null,
                    cancelLabel: cancelLabel,
                    prompt: prompt || formatLog('ui_search_deck'),
                    source: sourceList
                }
            });
        };

        const state = get();
        const isUiBusy = state.effectSelectionState.isOpen || state.targetingState.isOpen || state.searchState.isOpen || state.zoneSelectionState.isOpen;
        if (isUiBusy) {
            useGameStore.setState({ modalQueue: [...state.modalQueue, execute] });
        } else {
            execute();
        }
    },


    resolveSearch: (cardId) => {
        const { searchState } = get();
        if (searchState.onSelect) {
            searchState.onSelect(cardId);
        }
    },

    cancelSearch: () => {
        const onCancel = get().searchState.onCancel;
        get().clearSelectedCards();
        set({ searchState: { isOpen: false, filter: null, onSelect: null, onCancel: null, cancelLabel: undefined, prompt: undefined, source: undefined } });
        if (onCancel) onCancel();
        get().processUiQueue();
    },

    drawCard: (skipLog?: boolean) => {
        get().pushHistory();
        set((state) => {
            if (state.deck.length === 0) return state;
            const cardId = state.selectedDeckCardId && state.deck.includes(state.selectedDeckCardId)
                ? state.selectedDeckCardId
                : state.deck[0];
            const grabbedCard = state.cards[cardId];
            const cardName = getCardName(grabbedCard, state.language);
            const isInitialSetup =
                state.monsterZones.every(z => z === null) &&
                state.extraMonsterZones.every(z => z === null) &&
                state.spellTrapZones.every(z => z === null) &&
                state.fieldZone === null &&
                state.graveyard.length === 0 &&
                state.banished.length === 0;

            const logMsg = isInitialSetup
                ? formatLog('log_starting_hand', { card: cardName })
                : ((state.selectedDeckCardId && state.deck.includes(state.selectedDeckCardId))
                    ? formatLog('log_search_deck', { card: cardName })
                    : formatLog('log_draw_card', { card: cardName }));

            const newLogs = skipLog ? state.logs : [logMsg, ...state.logs];

            return {
                deck: state.deck.filter(id => id !== cardId),
                hand: [...state.hand, cardId],
                logs: newLogs,
                selectedDeckCardId: null // Reset after draw
            };
        });
    },

    setDeck: (newDeck) => {
        get().pushHistory();
        set({ deck: newDeck });
    },

    shuffleDeck: () => set((state) => {
        const newDeck = [...state.deck];
        // Fisher-Yates Shuffle
        for (let i = newDeck.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [newDeck[i], newDeck[j]] = [newDeck[j], newDeck[i]];
        }
        return {
            deck: newDeck
        };
    }),


    sortDeck: () => set((state) => {
        // Sort by ID/Type to return to "original" state
        // Initial sorting logic from page.tsx:
        // P-Monsters (Level Asc), Non-P Monsters, Spells, Traps
        // We need to access CARD_DATABASE or just sort by current cards data?
        // state.cards has the data.

        const newDeck = [...state.deck].sort((a, b) => {
            const cardA = state.cards[a];
            const cardB = state.cards[b];
            if (!cardA || !cardB) return 0;

            const getOrder = (c: any) => {
                if (c.type === 'MONSTER') {
                    if (c.subType?.includes('PENDULUM')) return 1;
                    return 2;
                }
                if (c.type === 'SPELL') return 3;
                if (c.type === 'TRAP') return 4;
                return 5;
            };

            const orderA = getOrder(cardA);
            const orderB = getOrder(cardB);

            if (orderA !== orderB) return orderA - orderB;

            // Same category
            if (orderA === 1) { // P-Monsters
                const levelDiff = (cardA.level || 0) - (cardB.level || 0);
                if (levelDiff !== 0) return levelDiff;
            }

            // Fallback to ID (Canonical Order)
            // Specific Swap for User Request: Necro Slime (c015) vs Defense Soldier (c033)
            // Request: "Swap them". So Defense < Necro.
            if (a === 'c015' && b === 'c033') return 1;
            if (a === 'c033' && b === 'c015') return -1;

            // Specific Swap for User Request: Swamp King (c006) vs Zero King (c034)
            // Natural: c006 < c034. Swap -> Zero King (c034) First.
            if (a === 'c006' && b === 'c034') return 1;
            if (a === 'c034' && b === 'c006') return -1;

            return (cardA.cardId || a).localeCompare(cardB.cardId || b);
        });

        return {
            deck: newDeck
        };
    }),



    addCardCopy: (targetId) => {
        const state = get();
        const card = state.cards[targetId];
        if (!card) return;

        const copies = state.deck.filter(id => state.cards[id].cardId === card.cardId).length;
        if (copies >= 3) {
            state.addLog(formatLog('log_max_copies_reached', { card: getCardName(card, state.language) }));
            return;
        }

        const newInstanceId = `inst_${card.cardId}_${Date.now()}`;
        const newCards = {
            ...state.cards,
            [newInstanceId]: { ...card, id: newInstanceId }
        };

        const targetIndex = state.deck.indexOf(targetId);
        const newDeck = [...state.deck];
        newDeck.splice(targetIndex + 1, 0, newInstanceId);

        get().pushHistory();
        set({ cards: newCards, deck: newDeck });
    },

    removeCardCopy: (targetId) => {
        const state = get();
        const card = state.cards[targetId];
        if (!card) return;

        const copies = state.deck.filter(id => state.cards[id].cardId === card.cardId).length;
        if (copies <= 1) {
            state.addLog(formatLog('log_min_copies_reached', { card: getCardName(card, state.language) }));
            return;
        }

        const newDeck = state.deck.filter(id => id !== targetId);
        const newCards = { ...state.cards };
        delete newCards[targetId];

        get().pushHistory();
        set({ cards: newCards, deck: newDeck });
    },

    addExtraDeckCopy: (cardId: string) => {
        const state = get();
        // Find an instance with this cardId in extraDeck (or existing cards map)
        let existingInstance = state.extraDeck.find(id => state.cards[id]?.cardId === cardId);
        if (!existingInstance) {
            existingInstance = Object.keys(state.cards).find(id => state.cards[id]?.cardId === cardId);
        }
        if (!existingInstance) return;

        const card = state.cards[existingInstance];
        const copies = state.extraDeck.filter(id => state.cards[id].cardId === cardId).length;
        if (copies >= 3) {
            state.addLog(formatLog('log_max_copies_reached', { card: getCardName(card, state.language) }));
            return;
        }

        const newInstanceId = `inst_${cardId}_${Date.now()}`;
        const newCards = {
            ...state.cards,
            [newInstanceId]: {
                ...card,
                id: newInstanceId,
                faceUp: false,
                materials: []
            }
        };

        const newExtraDeck = sortExtraDeck([...state.extraDeck, newInstanceId], newCards);

        get().pushHistory();
        set({
            cards: newCards,
            extraDeck: newExtraDeck
        });
    },


    removeExtraDeckCopy: (cardId: string, instanceId?: string) => {
        const state = get();
        // Find instances with this cardId in extraDeck
        const instancesToRemove = state.extraDeck.filter(id => state.cards[id].cardId === cardId);

        if (instancesToRemove.length <= 1) {
            // If we only have 1 copy left, we might want to check if the user is trying to remove the last copy. 
            // Requirement says "1~3枚の範囲". So minimum is 1.
            const card = state.cards[instancesToRemove[0]];
            state.addLog(formatLog('log_min_copies_reached', { card: getCardName(card, state.language) }));
            return;
        }

        let toRemove = '';
        if (instanceId && instancesToRemove.includes(instanceId)) {
            toRemove = instanceId;
        } else {
            // Prioritize removing a face-down copy if available, so face-up cards sent to EX during duel are kept
            const faceDownCopy = instancesToRemove.slice().reverse().find(id => !state.cards[id]?.faceUp);
            toRemove = faceDownCopy || instancesToRemove[instancesToRemove.length - 1];
        }

        const card = state.cards[toRemove];
        const newExtraDeck = state.extraDeck.filter(id => id !== toRemove);
        const newCards = { ...state.cards };
        delete newCards[toRemove];

        get().pushHistory();
        set({
            cards: newCards,
            extraDeck: newExtraDeck
        });
    },

    resetGame: () => {
        const state = get();

        // 1. Clean cards and enrich with CARD_DATABASE if properties were stripped during compression
        const newCards: { [id: string]: Card } = {};
        Object.entries(state.cards).forEach(([id, card]) => {
            if (!card) return;
            // Exclude temporary tokens on game reset
            if (card.cardId === 'c_token_nibiru' || (card.type as any) === 'TOKEN') return;

            const dbDef = (card.cardId && CARD_DATABASE[card.cardId]) ? CARD_DATABASE[card.cardId] : null;
            newCards[id] = {
                ...(dbDef || {}),
                ...card,
                imageUrl: card.imageUrl || dbDef?.imageUrl,
                name: card.name || dbDef?.name || '',
                nameJa: card.nameJa || dbDef?.nameJa || '',
                description: card.description || dbDef?.description || ''
            };
        });

        const isExtra = (id: string) => {
            const def = newCards[id];
            if (!def || !def.subType) return false;
            const st = def.subType.toUpperCase();
            return st.includes('FUSION') || st.includes('SYNCHRO') || st.includes('XYZ') || st.includes('LINK');
        };

        const allInstanceIds = Object.keys(newCards);
        const extraInstances = allInstanceIds.filter(id => isExtra(id));
        const mainInstances = allInstanceIds.filter(id => !isExtra(id));

        // Preserve current deck order for existing valid main deck cards, append off-deck main cards
        const validExistingDeck = (state.deck || []).filter(id => newCards[id] && !isExtra(id));
        const offDeckMain = mainInstances.filter(id => !validExistingDeck.includes(id));
        const finalizedDeck = Array.from(new Set([...offDeckMain, ...validExistingDeck]));

        // Reset face-up state for all Extra Deck cards to face-down (false)
        extraInstances.forEach(id => {
            if (newCards[id]) {
                newCards[id] = { ...newCards[id], faceUp: false };
            }
        });

        const sortedExtraDeck = sortExtraDeck(Array.from(new Set(extraInstances)), newCards);

        set({
            cards: newCards,
            deck: finalizedDeck,
            extraDeck: sortedExtraDeck,
            hand: [],
            graveyard: [],
            banished: [],
            monsterZones: [null, null, null, null, null],
            spellTrapZones: [null, null, null, null, null],
            fieldZone: null,
            extraMonsterZones: [null, null],
            materials: {},
            lp: 8000,
            opponentLp: 8000,
            ftkVictory: false,
            normalSummonUsed: false,
            turnEffectUsage: {},
            cardFlags: {},
            triggerCandidates: [],
            pendulumSummonCount: 0,
            cardPropertyModifiers: {},
            selectedDeckCardId: null,
            history: [],
            historySource: undefined,
            jumpHistory: [],
            logs: [],
            isEffectActivated: false,
            currentStepIndex: -1,
            beyondLockActive: false,

            // Replay Clean
            isReplaying: false,
            replayAnimations: null,
            activeReplayCardId: null,
            activeReplayInstanceId: null,
            activeReplayZone: null,
            activeReplayEffectType: null,
            replayOriginalLogs: null,
            showPendulumCutIn: false,
            showHarmoniaCutIn: false,

            // Handtraps & Simulation Flags
            ashBlossomUsed: false,
            showAshBlossomCutIn: false,
            drollUsed: false,
            drollActive: false,
            showDrollCutIn: false,
            harmoniaUsed: false,
            infiniteImpermanenceUsed: false,
            showInfiniteImpermanenceCutIn: false,
            nibiruUsed: false,
            summonCount: 0,
            showNibiruCutIn: false,
            zeusNegationUsed: false,
            impulseUsed: false,
            showImpulseCutIn: false,

            // UI & Logic States
            modalQueue: [],
            pendingChain: [],
            pendingEffects: [],
            isBatching: false,
            isLinkSummoningActive: false,
            isMaterialMove: false,
            isTellBuffActive: false,
            lastEffectSourceId: null,
            searchState: { isOpen: false, filter: null, onSelect: null, prompt: undefined, source: undefined },
            effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
            targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
            zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null },
        });
    },

    resetTurn: () => {
        get().pushHistory();
        set((state) => ({
            turnEffectUsage: {},
            normalSummonUsed: false,
            pendulumSummonCount: 0,
            beyondLockActive: false,
            isTellBuffActive: false,
            summonCount: 0,
            ashBlossomUsed: false,
            infiniteImpermanenceUsed: false,
            nibiruUsed: false,
            impulseUsed: false,
            drollUsed: false,
            drollActive: false,
            harmoniaUsed: false,
            zeusNegationUsed: false,
        }));
    },

    startSynchroSummon: (extraDeckCardId) => {
        useGameStore.setState({ isHistoryBatching: true }); // Start batching for Synchro selection
        const store = get();
        const card = store.cards[extraDeckCardId];
        const level = card.level ?? CARD_DATABASE[card.cardId]?.level ?? 0;

        // Helper for Effective Level
        const getEffLevel = (cId: string) => {
            const mod = store.cardPropertyModifiers[cId]?.level;
            return mod !== undefined ? mod : (store.cards[cId].level ?? CARD_DATABASE[store.cards[cId].cardId]?.level ?? 0);
        };

        store.startTargeting(
            (c) => {
                const isField = store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id);
                if (!isField) return false;
                if (store.cardFlags[c.id]?.includes('isHarmoniaPlaced')) return false;
                if (c.subType?.includes('XYZ') || c.subType?.includes('LINK')) return false;
                if (!c.subType?.includes('TUNER')) return false;

                // c035 Tuner Requirement: "DD" Tuner
                if (card.cardId === 'c035' && !isDDArchetype(c)) return false;

                return true;
            },
            (tunerId) => {
                const tunerLv = getEffLevel(tunerId);
                const selectedNonTuners: string[] = [];
                let currentNonTunerLvSum = 0;

                const selectNextNonTuner = () => {
                    store.startTargeting(
                        (c) => {
                            const isField = store.monsterZones.includes(c.id) || store.extraMonsterZones.includes(c.id);
                            if (!isField) return false;
                            if (store.cardFlags[c.id]?.includes('isHarmoniaPlaced')) return false;
                            if (c.id === tunerId || selectedNonTuners.includes(c.id)) return false;
                            if (c.subType?.includes('XYZ') || c.subType?.includes('LINK')) return false;
                            if (c.subType?.includes('TUNER')) return false;

                            // Check Level Match (User Friendly: Only highlight valid levels that don't exceed target)
                            const nonTunerLv = getEffLevel(c.id);
                            if (tunerLv + currentNonTunerLvSum + nonTunerLv > level) return false;

                            // c035 Requirement: "DDD" non-Tuner
                            if (card.cardId === 'c035' && !(c.name.includes('DDD') || c.nameJa?.includes('DDD') || c.nameJa?.includes('ＤＤＤ'))) return false;

                            // c020 (Siegfried) Requirement: "DD" non-Tuner (c041 Alexander has no non-Tuner archetype restrictions)
                            if (card.cardId === 'c020' && !isDDArchetype(c)) return false;

                            return true;
                        },
                        (nonTunerId) => {
                            selectedNonTuners.push(nonTunerId);
                            currentNonTunerLvSum += getEffLevel(nonTunerId);

                            if (tunerLv + currentNonTunerLvSum === level) {
                                store.startZoneSelection(formatLog('prompt_select_zone_synchro'),
                                    (t, i) => {
                                        if (t === 'MONSTER_ZONE') {
                                            return store.monsterZones[i] === null || [tunerId, ...selectedNonTuners].includes(store.monsterZones[i]!);
                                        }
                                        if (t === 'EXTRA_MONSTER_ZONE') {
                                            // Rule: EMZ can only be used if:
                                            // 1. Both EMZs are empty, OR
                                            // 2. The target EMZ is occupied by a material, OR
                                            // 3. The other EMZ is occupied AND at least one material is from EMZ
                                            const otherEmzIdx = 1 - i;
                                            const otherEmzId = store.extraMonsterZones[otherEmzIdx];
                                            const currentEmzId = store.extraMonsterZones[i];
                                            const materialIds = [tunerId, ...selectedNonTuners];

                                            // Check if any material is from EMZ
                                            const materialFromEMZ = materialIds.some(mid => store.extraMonsterZones.includes(mid));

                                            // If other EMZ is occupied by non-material AND no material from EMZ -> forbidden
                                            const isOtherOccupiedByNonMaterial = otherEmzId !== null && !materialIds.includes(otherEmzId);
                                            if (isOtherOccupiedByNonMaterial && !materialFromEMZ) return false;

                                            return currentEmzId === null || materialIds.includes(currentEmzId);
                                        }

                                        return false;
                                    },
                                    (t, i) => {
                                        store.resolveSynchroSummon(tunerId, selectedNonTuners, extraDeckCardId, t, i);
                                    }
                                );
                            } else if (tunerLv + currentNonTunerLvSum < level) {
                                // Need more non-Tuners
                                selectNextNonTuner();
                            }
                        }
                    );
                };

                selectNextNonTuner();
            }
        );
    },



    startXyzSummon: (extraDeckCardId) => {
        set({ isEffectActivated: true, isHistoryBatching: true }); // Start batching for Xyz selection
        const store = get();
        const card = store.cards[extraDeckCardId];
        const rank = card.rank || card.level || 0;
        const options: { label: string, value: string }[] = [];

        // Default Standard Xyz (Rank check)
        // Tell (c021) Exception: User wants ONLY Rank-Up. Remove standard.
        // Machinex (c018) Exception: User wants ONLY Overlay. Remove standard.
        // Fix: Use card.cardId to check definition, not extraDeckCardId (instance ID).
        if (card.cardId !== 'c021' && card.cardId !== 'c018' && !options.some(o => o.value === 'standard')) {
            options.push({ label: formatLog('ui_xyz_summon_rank', { rank: rank.toString() }), value: 'standard' });
        }

        // Machinex
        if (card.cardId === 'c018') {
            const hasDDD = [...store.monsterZones, ...store.extraMonsterZones].some(id => id && store.cards[id].name.includes('DDD'));
            if (hasDDD) options.push({ label: formatLog('ui_xyz_overlay_ddd'), value: 'machinex_special' });
        }
        // Tell
        const isTell = card.cardId === 'c021';
        if (isTell) {
            // Rank-Up on Rank 4 "DD" Xyz (Solomon c025, Caesar c022)
            // Data check: Rank 4, Name includes 'DD', SubType includes 'XYZ'.
            const rank4DD = [...store.monsterZones, ...store.extraMonsterZones].some(id => {
                if (!id) return false;
                const c = store.cards[id];
                const r = c.rank || c.level || 0; // Fallback just in case, but we added rank.
                return r === 4 && isDDArchetype(c) && (c.subType?.includes('XYZ') || false);
            });
            if (rank4DD) options.push({ label: formatLog('ui_xyz_rank_up'), value: 'tell_rankup' });
        }

        // Ark Crisis (c029)
        // Requirement: 4 Materials (Fusion + Synchro + Xyz + Pendulum)
        // This is a Special Summon procedure, separate from Xyz/Fusion.
        // We add it here allowing invocation via "Special Summon" (which Xyz btn simulates for now).
        if (card.cardId === 'c029') {
            options.push({ label: formatLog('ui_special_summon_4_mats'), value: 'ark_crisis_special' });
        }

        if (options.length === 0) {
            store.addLog(formatLog('log_xyz_no_options'));
            return;
        }

        if (options.length === 1) {
            doXyz(options[0].value);
        } else {
            store.startEffectSelection(formatLog('prompt_select_xyz_type'), options, (val) => doXyz(val));
        }

        function doXyz(mode: string) {
            const currentStore = get(); // Get fresh state
            const getEffectiveLevel = (c: Card) => {
                const mod = currentStore.cardPropertyModifiers[c.id]?.level;
                return mod !== undefined ? mod : (c.level || 0);
            };

            if (mode === 'standard') {
                const materials: string[] = [];
                const required = 2; // Default for now. Could interpret from card description if parsed, but 2 is standard.
                store.clearSelectedCards();

                const selectNext = () => {
                    console.log('selectNext called. Materials:', materials);
                    if (materials.length >= required) {
                        console.log('Materials complete. Proceeding to Zone Selection.');
                        // Select Zone
                        store.startZoneSelection(formatLog('prompt_select_zone_xyz'),
                            (t, i) => {
                                if (t === 'SPELL_TRAP_ZONE' || t === 'FIELD_ZONE') return false;
                                const s = get();
                                if (t === 'MONSTER_ZONE') {
                                    return s.monsterZones[i] === null || materials.includes(s.monsterZones[i]!);
                                }
                                if (t === 'EXTRA_MONSTER_ZONE') {
                                    const otherEmzIdx = 1 - i;
                                    const otherEmzId = s.extraMonsterZones[otherEmzIdx];
                                    const currentEmzId = s.extraMonsterZones[i];

                                    // Check if any material is from EMZ
                                    const materialFromEMZ = materials.some(mid => s.extraMonsterZones.includes(mid));

                                    // If other EMZ is occupied by non-material AND no material from EMZ -> forbidden
                                    const isOtherOccupiedByNonMaterial = otherEmzId !== null && !materials.includes(otherEmzId);
                                    if (isOtherOccupiedByNonMaterial && !materialFromEMZ) return false;

                                    return currentEmzId === null || materials.includes(currentEmzId);
                                }
                                return false;
                            },
                            (t, i) => {
                                console.log('Zone selected. resolving Xyz Summon.');
                                store.resolveXyzSummon(extraDeckCardId, materials, t, i);
                                store.clearSelectedCards();
                            }
                        );
                        return;
                    }



                    store.startTargeting(
                        (c) => {
                            const s = get();
                            const onField = s.monsterZones.includes(c.id) || s.extraMonsterZones.includes(c.id);
                            if (!onField) return false;
                            if (s.cardFlags[c.id]?.includes('isHarmoniaPlaced')) return false;
                            if (materials.includes(c.id)) return false;
                            const effLevel = (() => {
                                const mod = s.cardPropertyModifiers[c.id]?.level;
                                return mod !== undefined ? mod : c.level;
                            })();
                            if (effLevel === undefined) return false; // Must have Level
                            const match = effLevel === rank;
                            if (!match) return false;

                            // c022 (Caesar) or c023 (Executive Caesar) Requirement: Fiend (exclude c037 in current pool)
                            if ((extraDeckCardId === 'c022' || extraDeckCardId === 'c023') && c.cardId === 'c037') return false;

                            const extraCardId = store.cards[extraDeckCardId]?.cardId;
                            if ((extraCardId === 'c025' || extraCardId === 'c044') && !isDDArchetype(c)) return false;

                            console.log(`Checking ${c.name} (${c.id}): Level ${effLevel} vs Rank ${rank}. Match: ${match}`);
                            return match;
                        },
                        (id) => {
                            console.log('Material selected:', id);
                            materials.push(id);
                            store.addSelectedCard(id);
                            // Avoid potential recursion stack issues or state batching by deferring slightly?
                            // setTimeout(selectNext, 0);
                            // Direct call is usually fine in event handlers, but startTargeting toggles state.
                            selectNext();
                        }
                    );
                };
                console.log('Starting Xyz Selection. Rank:', rank);
                selectNext();
            } else if (mode === 'machinex_special') {
                store.startTargeting(
                    (c: any) => (currentStore.monsterZones.includes(c.id) || currentStore.extraMonsterZones.includes(c.id)) && isDDArchetype(c) && (c.name.includes('DDD') || (c.nameJa && c.nameJa.includes('DDD'))), // Fixed: User Requirement "DDD" not just "DD"

                    (targetId) => {
                        store.startZoneSelection(formatLog('prompt_select_zone_machinex'),
                            (t, i) => {
                                const s = get();
                                if (t === 'MONSTER_ZONE') {
                                    return s.monsterZones[i] === null || targetId === s.monsterZones[i];
                                }
                                if (t === 'EXTRA_MONSTER_ZONE') {
                                    // DEUS MACHINEX Exception: Allow if replacing the target (Overlay)
                                    if (s.extraMonsterZones[i] === targetId) return true;

                                    // If target is NOT in this EMZ, we must respect standard EMZ occupancy rules.
                                    // 1. Zone must be empty.
                                    if (s.extraMonsterZones[i] !== null) return false;

                                    // 2. Extra Monster Zone Restriction (1 per player).
                                    // If the OTHER EMZ is occupied by a card that is NOT the target monster (which will stay/leave depending on rules, but here it's the target),
                                    // then this EMZ cannot be used.
                                    const otherEmzIdx = 1 - i;
                                    const otherOccupant = s.extraMonsterZones[otherEmzIdx];
                                    if (otherOccupant !== null && otherOccupant !== targetId) {
                                        return false;
                                    }

                                    return true;
                                }
                                return false;
                            },
                            (t, i) => {
                                store.resolveXyzSummon(extraDeckCardId, [targetId], t, i);
                            }
                        );
                    }
                );
            } else if (mode === 'tell_rankup') {
                store.startTargeting(
                    (c: any) => (currentStore.monsterZones.includes(c.id) || currentStore.extraMonsterZones.includes(c.id)) && (c.rank === 4) && isDDArchetype(c) && (c.subType?.includes('XYZ') || false),
                    (targetId) => {
                        store.startZoneSelection(formatLog('prompt_select_zone_tell'),
                            (t, i) => {
                                const s = get();
                                if (t === 'MONSTER_ZONE') {
                                    return s.monsterZones[i] === null || targetId === s.monsterZones[i];
                                }
                                if (t === 'EXTRA_MONSTER_ZONE') {
                                    // EMZ Rule: If target is in MMZ (not EMZ), cannot use other empty EMZ
                                    const targetInEMZ = s.extraMonsterZones.includes(targetId);
                                    const otherEmzIdx = 1 - i;
                                    const otherEmzId = s.extraMonsterZones[otherEmzIdx];
                                    const currentEmzId = s.extraMonsterZones[i];

                                    // If other EMZ is occupied by non-target AND target is NOT in EMZ -> forbidden
                                    if (otherEmzId !== null && otherEmzId !== targetId && !targetInEMZ) {
                                        return false;
                                    }

                                    return currentEmzId === null || targetId === currentEmzId;
                                }
                                return false;
                            },

                            (t, i) => {
                                store.resolveXyzSummon(extraDeckCardId, [targetId], t, i);
                            }
                        );
                    }
                );
            } else if (mode === 'ark_crisis_special') {
                const materials: string[] = [];
                const required = 4;
                store.clearSelectedCards(); // Reuse Xyz helper if available, or just standard strings
                // We use standard logic but 4 times.

                const selectNext = () => {
                    if (materials.length >= required) {
                        // Validate
                        const isComputable = checkArkCrisisMaterials(materials.map(id => currentStore.cards[id]));
                        if (!isComputable) {
                            // Reset?
                            // materials.length = 0; 
                            // store.clearSelectedCards();
                            // We should arguably cancel or retry. For now, abort log.
                            return;
                        }

                        // Select Zone
                        store.startZoneSelection(formatLog('prompt_select_zone_arc_crisis'),
                            (t, i) => t === 'MONSTER_ZONE' && currentStore.monsterZones[i] === null, // Only Monster Zone? Or EMZ? ED SS logic allows EMZ.
                            // Standard Rule: SS from ED -> EMZ or Linked Zone.
                            // For Sim simplicity: Limit to Monster Zone if we want, or allow EMZ.
                            // Let's use standard logic from doXyz Standard: check EMZ occupancy.
                            // But Ark Crisis doesn't use Xyz rules (materials are sent to GY).
                            // Let's default to Monster Zone for simplicity unless user requests EMZ logic for it.
                            // Actually, let's allow "Any Empty Monster Zone" to be safe.

                            (t, i) => {
                                store.resolveXyzSummon(extraDeckCardId, materials, t, i);
                                store.clearSelectedCards();
                            }
                        );
                        return;
                    }

                    store.startTargeting(
                        (c) => {
                            // Valid Scope: Monster Zones, EMZ, and Graveyard. NOT P-Zones.
                            const s = get();
                            const onMonsterField = s.monsterZones.includes(c.id) || s.extraMonsterZones.includes(c.id);
                            const inGraveyard = s.graveyard.includes(c.id);

                            if (!onMonsterField && !inGraveyard) return false;

                            // Explicitly exclude Spell/Trap Zones (P-Zones) even if they contain P-Monsters
                            if (s.spellTrapZones.includes(c.id)) return false;

                            // Don't select already selected
                            if (materials.includes(c.id)) return false;

                            // DDD Name Check
                            const hasDDD = c.name.includes('DDD') || (c.nameJa && c.nameJa.includes('DDD'));
                            if (!hasDDD) return false;

                            // Safety: ensure it's a monster card
                            if (c.type !== 'MONSTER') return false;

                            return true;
                        },
                        (id) => {
                            materials.push(id);
                            store.addSelectedCard(id); // Visual
                            selectNext();
                        }
                    );
                };

                selectNext();
            }
        }
    },



    resolveSynchroSummon: (tunerId, nonTunerIds, synchroCardId, toZoneType, toZoneIndex) => {
        set({ isHistoryBatching: true, isBatching: true, activeEffectCardId: null });
        try {
            set({ isMaterialMove: true });
            get().moveCard(tunerId, 'GRAVEYARD', 0, undefined, true, false, undefined, true, true);
            nonTunerIds.forEach(id => {
                get().moveCard(id, 'GRAVEYARD', 0, undefined, true, false, undefined, true, true);
            });
            set({ isMaterialMove: false });

            const tunerName = getCardName(get().cards[tunerId], get().language);
            const nonTunerNames = nonTunerIds.map(id => getCardName(get().cards[id], get().language)).join('＋');

            // Move Synchro Monster to Field (suppressHistoryPush=true)
            get().moveCard(synchroCardId, toZoneType, toZoneIndex, 'EXTRA_DECK', false, true, `mats:${tunerName}＋${nonTunerNames}`, false, true);
        } finally {
            set({ isHistoryBatching: false, isBatching: false });
            get().pushHistory(true);
            get().processPendingEffects();
            get().processUiQueue();
        }
    },

    resolveLinkSummon: (linkCardId, materialIds, destinationZoneId, toZoneIndex) => {
        set({ isHistoryBatching: true, isBatching: true, activeEffectCardId: null });
        const store = get();
        try {
            set({ isLinkSummoningActive: true, isMaterialMove: true });
            
            // 1. Move all materials (Synchronously update state without pushing history)
            materialIds.forEach(matId => {
                const loc = store.monsterZones.includes(matId) ? 'MONSTER_ZONE' : 'EXTRA_MONSTER_ZONE';
                // suppressHistoryPush=true, suppressTrigger=true, skipLog=true
                get().moveCard(matId, 'GRAVEYARD', 0, loc, true, false, undefined, true, true);
            });
            
            set({ isLinkSummoningActive: false, isMaterialMove: false });

            // 2. Move Link Monster (This call will try to push history, but isHistoryBatching=true will stop it)
            const matNames = materialIds.map(id => getCardName(get().cards[id], get().language)).join(', ');
            get().moveCard(linkCardId, destinationZoneId, toZoneIndex, 'EXTRA_DECK', false, true, `link`, false, true);
            
            get().addLog(formatLog('log_summon_materials', { materials: matNames }));
        } finally {
            set({ isHistoryBatching: false, isBatching: false });
            // 3. Manually push history ONCE after all moves are complete
            get().pushHistory(true);
            
            // Allow React to render Beyond on the field before starting the dialog UI queue
            setTimeout(() => {
                get().processPendingEffects();
                get().processUiQueue();
            }, 300);
        }
    },

    resolveXyzSummon: (xyzCardId, materialIds, toZoneType, toZoneIndex) => {
        const store = get();
        const xyzCard = store.cards[xyzCardId];
        const isXyzMonster = xyzCard.subType?.includes('XYZ') || xyzCardId === 'c018';
        const isArkCrisis = xyzCard.cardId === 'c029';
        const shouldAttach = isXyzMonster && !isArkCrisis;
        set({ isHistoryBatching: true, isBatching: true, activeEffectCardId: null });
        try {
            // 1. Update Materials and Cleanup Modifiers
            set((state) => {
                const newMaterials = { ...state.materials };
                const newCardPropertyModifiers = { ...state.cardPropertyModifiers };
                let allMaterials: string[] = [];

                materialIds.forEach(matId => {
                    if (shouldAttach) {
                        allMaterials.push(matId);
                        if (newMaterials[matId]) {
                            allMaterials.push(...newMaterials[matId]);
                            delete newMaterials[matId];
                        }
                    }
                    if (newCardPropertyModifiers[matId]) {
                        delete newCardPropertyModifiers[matId];
                    }
                });

                if (shouldAttach) {
                    newMaterials[xyzCardId] = allMaterials;
                }

                const newExtraDeck = state.extraDeck.filter(id => id !== xyzCardId);

                return {
                    ...state,
                    extraDeck: newExtraDeck,
                    materials: newMaterials,
                    cardPropertyModifiers: newCardPropertyModifiers,
                };
            });

            // 2. Perform Movement via moveCard for Consistency and Logging
            const materialNames = materialIds.map(id => getCardName(get().cards[id], get().language)).join('＋');

            materialIds.forEach(matId => {
                const s = get();
                let fromLoc: any = undefined;
                if (s.monsterZones.includes(matId)) fromLoc = 'MONSTER_ZONE';
                else if (s.extraMonsterZones.includes(matId)) fromLoc = 'EXTRA_MONSTER_ZONE';
                else if (s.spellTrapZones.includes(matId)) fromLoc = 'SPELL_TRAP_ZONE';
                else if (s.graveyard.includes(matId)) fromLoc = 'GRAVEYARD';

                const destination = isArkCrisis ? 'BANISHED' : (shouldAttach ? 'MATERIAL' : 'GRAVEYARD');
                get().moveCard(matId, destination, 0, fromLoc, true, false, undefined, true, true);
            });

            const variant = `mats:${materialNames}`;
            get().moveCard(xyzCardId, toZoneType, toZoneIndex, 'EXTRA_DECK', false, true, variant, false, true);

        } finally {
            set({ isHistoryBatching: false, isBatching: false });
            get().pushHistory(true);
        }

        // Trigger check: Temujin (c007/c019) and Ragnarok P-effect (c008)
        // resolveXyzSummon bypasses moveCard, so we manually fire the trigger here.
        const stateAfterXyz = get();
        const xyzCardAfter = stateAfterXyz.cards[xyzCardId];
        if (xyzCardAfter && xyzCardAfter.name.includes('DD')) {
            const candidates: string[] = [];
            [...stateAfterXyz.monsterZones, ...stateAfterXyz.extraMonsterZones].forEach(mid => {
                if (!mid || mid === xyzCardId) return;
                // Skip if the card was just used as a material or is overlayed under any card
                if (materialIds.includes(mid)) return;
                const isUnderOther = Object.values(stateAfterXyz.materials).some(mats => mats.includes(mid));
                if (isUnderOther) return;
                if (stateAfterXyz.materials[xyzCardId]?.includes(mid)) return;

                if (isCardNegated(stateAfterXyz, mid)) return;
                const card = stateAfterXyz.cards[mid];
                if (card.cardId === 'c007' || card.cardId === 'c019' || card.cardId === 'c041') {
                    const optKey = `${card.name}_opt`;
                    if (!stateAfterXyz.turnEffectUsage[optKey] && stateAfterXyz.graveyard.some(g => stateAfterXyz.cards[g].name.includes('DD') && stateAfterXyz.cards[g].type === 'MONSTER')) {
                        candidates.push(mid);
                    }
                }
                if (card.cardId === 'c008') {
                    const optKey = `${card.name}_summon_opt`;
                    if (!stateAfterXyz.turnEffectUsage[optKey] && stateAfterXyz.graveyard.some(g => stateAfterXyz.cards[g].name.includes('DDD') && stateAfterXyz.cards[g].type === 'MONSTER')) {
                        candidates.push(mid);
                    }
                }
            });
            // Check Ragnarok (c008) in P-Zones
            [0, 4].forEach(pid => {
                const mid = stateAfterXyz.spellTrapZones[pid];
                if (mid && stateAfterXyz.cards[mid].cardId === 'c008') {
                    if (isCardNegated(stateAfterXyz, mid)) return;
                    const name = stateAfterXyz.cards[mid].name;
                    if (!stateAfterXyz.turnEffectUsage[`${name}_peffect_opt`] && stateAfterXyz.graveyard.some(g => stateAfterXyz.cards[g].name.includes('DD'))) {
                        candidates.push(mid);
                    }
                }
            });
            if (candidates.length > 0) {
                useGameStore.setState(prev => ({ triggerCandidates: [...prev.triggerCandidates, ...candidates] }));
            }
        }
    },

    startEffectSelection: (title: string, options: { label: string, value: string, disabled?: boolean, imageUrl?: string, count?: number }[], onSelect: (choice: string, isNegated?: boolean) => void, canAshBlossom = false, activatorId?: string, onCancel?: () => void) => {
        set({ isEffectActivated: true });
        const execute = () => {
            const currentOptions = [...options];
            const state = get();

            if (canAshBlossom && !state.ashBlossomUsed && state.ashBlossomSimulationEnabled) {
                currentOptions.push({
                    label: formatLog('ui_ash_blossom_negate'),
                    value: 'ash_blossom'
                });
            }

            // Infinite Impermanence Logic
            if (activatorId && state.infiniteImpermanenceSimulationEnabled && !state.infiniteImpermanenceUsed) {
                const inMZ = state.monsterZones.includes(activatorId) || state.extraMonsterZones.includes(activatorId);
                if (inMZ) {
                    currentOptions.push({
                        label: formatLog('ui_infinite_impermanence_negate'),
                        value: 'infinite_impermanence'
                    });
                }
            }

            // Impulse Logic
            if (activatorId && state.impulseSimulationEnabled && !state.impulseUsed) {
                const activatorCard = state.cards[activatorId];
                if (activatorCard) {
                    const impulseNames = ['スケール', 'アビス', 'グリフォン', 'オルトロス', 'カウント', 'ネクロ', '魔神王', '零王', 'ワンフォ', 'テムジン', '大王テムジン', 'アルフレッド', 'クロヴィス', 'ゼロ・マキナ', 'デスキャスター', 'Muckraker'];
                    const nameJa = activatorCard.nameJa || '';
                    const name = activatorCard.name || '';
                    
                    // Check if the effect prompt indicates a Special Summon or Fusion
                    const isSpecialSummonEffect = title.includes('特殊召喚') || title.includes('融合') || title.includes('蘇生') || title.includes('P召喚') || title.includes('ペンデュラム召喚');

                    if (impulseNames.some(n => nameJa.includes(n) || name.includes(n)) && isSpecialSummonEffect) {
                        currentOptions.push({
                            label: formatLog('ui_impulse_negate'),
                            value: 'impulse'
                        });
                    }
                }
            }

            // Harmonia Logic
            if (activatorId && state.harmoniaSimulationEnabled && !state.harmoniaUsed) {
                const inMZ = state.monsterZones.includes(activatorId) || state.extraMonsterZones.includes(activatorId);
                if (inMZ) {
                    currentOptions.push({
                        label: state.language === 'ja' ? '調和ノ天救竜で妨害' : 'Intervene with Harmonia',
                        value: 'harmonia'
                    });
                }
            }

            useGameStore.setState({
                effectSelectionState: {
                    isOpen: true,
                    title,
                    options: currentOptions,
                    onCancel: onCancel || null,
                    onSelect: (val) => {
                        if (val === 'no' || val === 'cancel') {
                            useGameStore.setState({ activeEffectCardId: null });
                        } else if (activatorId) {
                            useGameStore.setState({ activeEffectCardId: activatorId });
                        }
                        useGameStore.setState({ effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null, onCancel: null } });
                        const performZeusCheck = (resolveEffect: () => void, negateEffect: () => void, targetNameJa: string, targetNameEn: string) => {
                            const s2 = get();
                            const hasZeusRagnarok = [...s2.monsterZones, ...s2.extraMonsterZones].some(
                                (id) => id && s2.cards[id] && s2.cards[id].cardId === 'c028'
                            );

                            let ddCardsInGy: string[] = [];
                            let contractCardsInGy: string[] = [];

                            s2.graveyard.forEach(id => {
                                const c = s2.cards[id];
                                if (!c) return;
                                if (c.name.includes('DD') || c.nameJa?.includes('DD')) ddCardsInGy.push(id);
                                if (c.name.includes('Dark Contract') || c.nameJa?.includes('契約書')) contractCardsInGy.push(id);
                            });

                            const canPayZeusCost = ddCardsInGy.length > 0 && contractCardsInGy.length > 0 && (ddCardsInGy.length + contractCardsInGy.length > 1 || (ddCardsInGy[0] !== contractCardsInGy[0]));

                            if (hasZeusRagnarok && canPayZeusCost) {
                                s2.startEffectSelection(
                                    s2.language === 'ja' ? '墓地の「DD」と「契約書」を除外し「DDD天空王ゼウス・ラグナロク」の効果で無効にしますか？' : 'Banish 1 "DD" and 1 "Dark Contract" from GY to negate with "DDDD Sky King Zeus Ragnarok"?',
                                    [{ label: s2.language === 'ja' ? 'はい' : 'Yes', value: 'yes' }, { label: s2.language === 'ja' ? 'いいえ' : 'No', value: 'no' }],
                                    (choice: string) => {
                                        if (choice === 'yes') {
                                            const s3 = get();
                                            s3.startSearch(
                                                (c: any) => ddCardsInGy.includes(c.id),
                                                (ddToBanish: string) => {
                                                    const s4 = get();
                                                    s4.startSearch(
                                                        (c: any) => contractCardsInGy.includes(c.id) && c.id !== ddToBanish,
                                                        (contractToBanish: string) => {
                                                            const s5 = get();
                                                            const ddName = getCardName(s5.cards[ddToBanish], s5.language);
                                                            const contractName = getCardName(s5.cards[contractToBanish], s5.language);
                                                            s5.moveCard(ddToBanish, 'BANISHED', undefined, undefined, false, false, undefined, true);
                                                            s5.moveCard(contractToBanish, 'BANISHED', undefined, undefined, false, false, undefined, true);
                                                            s5.addLog(formatLog('log_zeus_negate_success', {
                                                                cost1: ddName,
                                                                cost2: contractName,
                                                                target: s5.language === 'ja' ? targetNameJa : targetNameEn
                                                            }));
                                                            negateEffect();
                                                        },
                                                        s4.language === 'ja' ? '無効化コストとして除外する「契約書」カードを選択' : 'Select "Dark Contract" to banish',
                                                        s4.graveyard
                                                    );
                                                },
                                                s3.language === 'ja' ? '無効化コストとして除外する「DD」カードを選択' : 'Select "DD" card to banish',
                                                s3.graveyard
                                            );
                                        } else {
                                            resolveEffect();
                                        }
                                    }
                                );
                            } else {
                                resolveEffect();
                            }
                        };

                        if (val === 'ash_blossom') {
                            const resolveAshBlossom = () => {
                                set({ ashBlossomUsed: true, showAshBlossomCutIn: true, activeEffectCardId: activatorId || null });
                                get().addLog(formatLog('log_ash_blossom_negated'));
                                get().pushHistory(true);
                                setTimeout(() => {
                                    set({ showAshBlossomCutIn: false, activeEffectCardId: null });
                                }, 1333);
                                onSelect(options[0].value, true);
                                get().processUiQueue();
                            };
                            const negateAshBlossom = () => {
                                set({ ashBlossomUsed: true }); // Activate, but negated
                                get().pushHistory(true);
                                onSelect(options[0].value, false);
                                get().processUiQueue();
                            };
                            performZeusCheck(resolveAshBlossom, negateAshBlossom, '灰流うらら', 'Ash Blossom');
                            return;
                        }

                        if (val === 'infinite_impermanence') {
                            const resolveImpermanence = () => {
                                set({ showInfiniteImpermanenceCutIn: true, infiniteImpermanenceUsed: true, activeEffectCardId: activatorId || null });
                                const activatorCard = state.cards[activatorId!];
                                get().addLog(formatLog('log_infinite_impermanence_negated', { card: getCardName(activatorCard, state.language) }));
                                get().pushHistory(true);
                                setTimeout(() => {
                                    set({ showInfiniteImpermanenceCutIn: false, activeEffectCardId: null });
                                }, 1333);
                                onSelect(options[0].value, true);
                                get().processUiQueue();
                            };
                            const negateImpermanence = () => {
                                set({ infiniteImpermanenceUsed: true }); // Activate, but negated
                                get().pushHistory(true);
                                onSelect(options[0].value, false);
                                get().processUiQueue();
                            };
                            performZeusCheck(resolveImpermanence, negateImpermanence, '無限泡影', 'Infinite Impermanence');
                            return;
                        }

                        if (val === 'impulse') {
                            const resolveImpulse = () => {
                                set({ showImpulseCutIn: true, impulseUsed: true, activeEffectCardId: activatorId || null });
                                const activatorCard = state.cards[activatorId!];
                                get().addLog(formatLog('log_impulse_negated', { card: getCardName(activatorCard, state.language) }));
                                get().pushHistory(true);
                                setTimeout(() => {
                                    set({ showImpulseCutIn: false, activeEffectCardId: null });
                                }, 1333);
                                onSelect(options[0].value, true);
                                if (state.infiniteImpermanenceUsed && activatorId) {
                                    get().addLog(formatLog('log_impulse_destroyed', { card: getCardName(activatorCard, state.language) }));
                                    get().moveCard(activatorId, 'GRAVEYARD');
                                }
                                get().processUiQueue();
                            };
                            const negateImpulse = () => {
                                set({ impulseUsed: true }); // Activate, but negated
                                get().pushHistory(true);
                                onSelect(options[0].value, false);
                                get().processUiQueue();
                            };
                            performZeusCheck(resolveImpulse, negateImpulse, '霊王の波動', 'Dominus Impulse');
                            return;
                        }

                        if (val === 'harmonia') {
                            const resolveHarmonia = () => {
                                set({ showHarmoniaCutIn: true, harmoniaUsed: true, activeEffectCardId: null });
                                get().addLog(formatLog('log_harmonia_activated'));
                                get().pushHistory(true);

                                setTimeout(() => {
                                    set({ showHarmoniaCutIn: false });
                                }, 1333);

                                // 1. Target 1 monster on the field to destroy
                                const monsterFilter = (c: Card): boolean => {
                                    const s = get();
                                    return s.monsterZones.includes(c.id) || s.extraMonsterZones.includes(c.id);
                                };

                                get().startTargeting(
                                    monsterFilter,
                                    (targetId: string) => {
                                        const s = get();
                                        const targetName = getCardName(s.cards[targetId], s.language);
                                        s.addLog(s.language === 'ja' ? `${targetName}を破壊（ハルモニア効果）` : `Destroyed "${targetName}" (Harmonia effect)`);
                                        useGameStore.setState({ activeEffectCardId: null });
                                        s.moveCard(targetId, 'GRAVEYARD');

                                        // 2. Queue the Harmonia extra effect to be resolved AFTER the main effect (e.g. search) completes
                                        const triggerHarmoniaExtra = () => {
                                            const s2 = get();
                                            s2.startEffectSelection(
                                                s2.language === 'ja' ? '調和ノ天救竜の追加効果を選択してください' : 'Select additional effect of Harmonia',
                                                [
                                                    { label: s2.language === 'ja' ? 'フィールドのカードを手札に戻す' : 'Return a card on the field to hand', value: 'bounce' },
                                                    { label: s2.language === 'ja' ? 'フィールドのモンスターを魔法・罠ゾーンに置く' : 'Place a monster on the field in S/T zone', value: 'place' }
                                                ],
                                                (choice: string) => {
                                                    if (choice === 'bounce') {
                                                        const sNow = get();
                                                        const hasFieldCard = [...sNow.monsterZones, ...sNow.extraMonsterZones, ...sNow.spellTrapZones, sNow.fieldZone].some(id => id !== null);
                                                        if (!hasFieldCard) {
                                                            useGameStore.setState({ activeEffectCardId: null });
                                                            return;
                                                        }

                                                        const fieldCardFilter = (c: Card): boolean => {
                                                            const s = get();
                                                            return s.monsterZones.includes(c.id) ||
                                                                   s.extraMonsterZones.includes(c.id) ||
                                                                   s.spellTrapZones.includes(c.id) ||
                                                                   s.fieldZone === c.id;
                                                        };

                                                        get().startTargeting(
                                                            fieldCardFilter,
                                                            (bounceId: string) => {
                                                                const s3 = get();
                                                                const bounceName = getCardName(s3.cards[bounceId], s3.language);
                                                                useGameStore.setState({ activeEffectCardId: null });
                                                                s3.moveCard(bounceId, 'HAND');
                                                                s3.addLog(s3.language === 'ja' ? `${bounceName}をバウンス（馬龍効果）` : `Bounced ${bounceName} (Baryon effect)`);
                                                                s3.pushHistory(true);
                                                            },
                                                            'normal'
                                                        );
                                                    } else if (choice === 'place') {
                                                        const sNow = get();
                                                        const hasTargetMonster = [...sNow.monsterZones, ...sNow.extraMonsterZones].some(id => id !== null);
                                                        const hasEmptySTZone = sNow.spellTrapZones.some(id => id === null);
                                                        if (!hasTargetMonster || !hasEmptySTZone) {
                                                            useGameStore.setState({ activeEffectCardId: null });
                                                            return;
                                                        }

                                                        const monsterFilter2 = (c: Card): boolean => {
                                                            const s = get();
                                                            return s.monsterZones.includes(c.id) || s.extraMonsterZones.includes(c.id);
                                                        };

                                                        get().startTargeting(
                                                            monsterFilter2,
                                                            (placeMonsterId: string) => {
                                                                const s3 = get();
                                                                const placeFilter = (type: any, index: any) => type === 'SPELL_TRAP_ZONE' && s3.spellTrapZones[index] === null;
                                                                s3.startZoneSelection(
                                                                    s3.language === 'ja' ? 'モンスターを置く魔法・罠ゾーンを選択してください' : 'Select Spell/Trap Zone to place the monster',
                                                                    placeFilter,
                                                                    (type: any, index: any) => {
                                                                        const s4 = get();
                                                                        const mName = getCardName(s4.cards[placeMonsterId], s4.language);
                                                                        
                                                                        // Mark the card as placed by Harmonia
                                                                        const currentFlags = s4.cardFlags[placeMonsterId] || [];
                                                                        const newFlags = [...currentFlags, 'isHarmoniaPlaced'];

                                                                        // Set card face up in S/T zone
                                                                        const updatedCards = {
                                                                            ...s4.cards,
                                                                            [placeMonsterId]: {
                                                                                ...s4.cards[placeMonsterId],
                                                                                faceUp: true
                                                                            }
                                                                        };

                                                                        useGameStore.setState({
                                                                            cards: updatedCards,
                                                                            activeEffectCardId: null,
                                                                            cardFlags: {
                                                                                ...s4.cardFlags,
                                                                                [placeMonsterId]: newFlags
                                                                            }
                                                                        });

                                                                        s4.moveCard(placeMonsterId, 'SPELL_TRAP_ZONE', index, undefined, false, false, undefined, true);
                                                                        s4.addLog(s4.language === 'ja' ? `${mName}を魔法・罠ゾーンに置く（パックビット効果）` : `Placed ${mName} in S/T Zone (Packbit effect)`);
                                                                        s4.pushHistory(true);
                                                                    }
                                                                );
                                                            },
                                                            'normal'
                                                        );
                                                    }
                                                }
                                            );
                                        };

                                        // Push to the bottom of the modalQueue so it runs after current chain link
                                        useGameStore.setState(prev => ({
                                            modalQueue: [...prev.modalQueue, triggerHarmoniaExtra]
                                        }));

                                        // 3. Resolve the original monster effect now
                                        if (activatorId) {
                                            useGameStore.setState({ activeEffectCardId: activatorId });
                                        }
                                        onSelect(options[0].value, false);
                                    },
                                    'red'
                                );
                            };

                            const negateHarmonia = () => {
                                set({ harmoniaUsed: true }); // Activate, but negated
                                get().pushHistory(true);
                                if (activatorId) {
                                    useGameStore.setState({ activeEffectCardId: activatorId });
                                }
                                onSelect(options[0].value, false);
                                get().processUiQueue();
                            };

                            performZeusCheck(resolveHarmonia, negateHarmonia, '調和ノ天救竜', 'Harmonia');
                            return;
                        }

                        onSelect(val, false);
                        get().processUiQueue();
                    }
                }
            });
        };

        const state = get();

        if (state.isBatching) {
            const id = Math.random().toString(36).substr(2, 9);
            useGameStore.setState({
                pendingChain: [...state.pendingChain, { id, label: title, execute }]
            });
            return;
        }

        const isUiBusy = state.effectSelectionState.isOpen || state.targetingState.isOpen || state.searchState.isOpen || state.zoneSelectionState.isOpen;
        if (isUiBusy) {
            useGameStore.setState({ modalQueue: [...state.modalQueue, execute] });
        } else {
            execute();
        }
    },

    resolveEffectSelection: (value) => {
        const { effectSelectionState } = get();
        if (effectSelectionState.onSelect) {
            effectSelectionState.onSelect(value);
        }
    },

    startTargeting: (filter, onSelect, mode = 'normal') => {
        set({ isEffectActivated: true });
        const execute = () => {
            useGameStore.setState({
                targetingState: {
                    isOpen: true,
                    filter: filter,
                    onSelect: (id) => {
                        useGameStore.setState({ targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' } });
                        onSelect(id);
                        get().processUiQueue();
                    },
                    mode
                }
            });
        };

        const state = get();
        const isUiBusy = state.effectSelectionState.isOpen || state.targetingState.isOpen || state.searchState.isOpen || state.zoneSelectionState.isOpen;
        if (isUiBusy) {
            useGameStore.setState({ modalQueue: [...state.modalQueue, execute] });
        } else {
            execute();
        }
    },

    resolveTarget: (cardId) => {

        const { targetingState } = get();
        if (targetingState.onSelect) {
            targetingState.onSelect(cardId);
        }
    },

    startZoneSelection: (prompt, filter, onSelect, onCancel) => {
        set({ isEffectActivated: true });
        const execute = () => {
            useGameStore.setState({
                zoneSelectionState: {
                    isOpen: true,
                    title: prompt || formatLog('ui_select_zone'),
                    filter: filter,
                    onCancel: onCancel || null,
                    onSelect: (type, index) => {
                        useGameStore.setState({ zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null, onCancel: null } });
                        onSelect(type, index);
                        get().processUiQueue();
                    }
                }
                // Log removed as requested
                // logs: [prompt, ...get().logs]
            });
        };

        const state = get();
        const isUiBusy = state.effectSelectionState.isOpen || state.targetingState.isOpen || state.searchState.isOpen || state.zoneSelectionState.isOpen;
        if (isUiBusy) {
            useGameStore.setState({ modalQueue: [...state.modalQueue, execute] });
        } else {
            execute();
        }
    },

    resolveZoneSelection: (type, index) => {
        const { zoneSelectionState } = get();
        if (zoneSelectionState.filter && !zoneSelectionState.filter(type, index)) return;
        if (zoneSelectionState.onSelect) {
            zoneSelectionState.onSelect(type, index);
        }
    },

    cancelTargeting: () => {
        set({
            targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
            isHistoryBatching: false,
            isBatching: false
        });
        get().processUiQueue();
    },

    cancelZoneSelection: () => {
        const onCancel = get().zoneSelectionState.onCancel;
        get().clearSelectedCards();
        set({
            zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null, onCancel: null },
            isHistoryBatching: false,
            isBatching: false
        });
        if (onCancel) onCancel();
        get().processUiQueue();
    },

    cancelEffectSelection: () => {
        const onCancel = get().effectSelectionState.onCancel;
        set({
            effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null, onCancel: null },
            isHistoryBatching: false,
            isBatching: false
        });
        if (onCancel) onCancel();
        get().processUiQueue();
    },

    changeLP: (amount) => {
        get().pushHistory();
        set((state) => ({
            lp: state.lp + amount,
            ...(amount < 0 ? { isTellBuffActive: true } : {})
        }));
    },

    setCardFlag: (cardId, flag) => set((state) => {
        const currentFlags = state.cardFlags[cardId] || [];
        if (currentFlags.includes(flag)) return state;
        return {
            cardFlags: {
                ...state.cardFlags,
                [cardId]: [...currentFlags, flag]
            }
        };
    }),

    activateEffect: (cardId) => {
        const { cards, beyondLockActive } = get();
        const card = cards[cardId];
        if (beyondLockActive && card?.cardId !== 'c038') {
            if (card?.type === 'MONSTER') {
                console.warn('Cannot activate monster or pendulum effects due to the lock effect of Beyond the Pendulum.');
                return;
            }
        }

        // Save pre-effect state for Undo and set activeEffectCardId for Replay
        get().pushHistory();
        set({ activeEffectCardId: cardId });

        const { hand, normalSummonUsed, monsterZones, extraMonsterZones } = get();

        // --- Helper: Run Standard Effect Logic ---
        const runStandardEffect = () => {
            // Trigger Persistence Rule: Activation of other effects does not clear pending triggers.
            if (card && EFFECT_LOGIC[card.cardId]) {
                const cid = card.cardId;
                const hoptExempt = ['c021', 'c014', 'c030', 'c032', 'c012', 'c010', 'c029', 'c027'];

                const usage = get().turnEffectUsage[cid] || 0;
                const isNegated = isCardNegated(get(), cardId);

                if (isNegated) {
                    const state = get();
                    const isKaliYugaOnField = [...state.monsterZones, ...state.extraMonsterZones].some(id => {
                        if (!id) return false;
                        return state.cards[id]?.cardId === 'c044' && !state.cardPropertyModifiers[id]?.isNegated;
                    });
                    const isFieldCard = state.monsterZones.includes(cardId) ||
                                        state.extraMonsterZones.includes(cardId) ||
                                        state.spellTrapZones.includes(cardId) ||
                                        state.fieldZone === cardId;
                    const negatedByKaliYuga = isKaliYugaOnField && isFieldCard && state.cards[cardId]?.cardId !== 'c044';

                    if (!negatedByKaliYuga) {
                        get().addLog(formatLog('log_effect_negated', { card: getCardName(card, get().language) }));
                    }
                    return;
                }

                if (hoptExempt.includes(cid) || usage < 1) {
                    useGameStore.setState({ isEffectActivated: false });
                    EFFECT_LOGIC[cid](get(), cardId);
                } else {
                    get().addLog(formatLog('log_hopt_used', { card: getCardName(card, get().language) }));
                }
            } else {
                // Deus Machinex (c018) has no manual activation effect, so suppress the warning
                if (card && card.cardId === 'c018') return;
            }
        };

        // --- Tribute Summon Intercept ---
        // Condition: Monster, Level 5+, In Hand, Normal Summon Available, Sufficient Tributes
        const inHand = hand.includes(cardId);
        if (inHand && card?.type === 'MONSTER' && (card.level || 0) >= 5 && !normalSummonUsed) {
            const requiredTributes = (card.level || 0) >= 7 ? 2 : 1;
            const availableTributes = [...monsterZones, ...extraMonsterZones].filter(id => id !== null);

            // If we have enough tributes, ask user
            if (availableTributes.length >= requiredTributes) {
                get().startEffectSelection(formatLog('prompt_tribute_summon', { card: getCardName(card, get().language) }),
                    [{ label: formatLog('ui_yes'), value: 'yes' }, { label: formatLog('ui_no'), value: 'no' }],
                    (choice) => {
                        if (choice === 'yes') {
                            // Start Tribute Selection
                            const tributes: string[] = [];
                            const selectNextTribute = () => {
                                if (tributes.length === requiredTributes) {
                                    // Execute Summon with Batching
                                    useGameStore.setState({ isBatching: true, isHistoryBatching: true });
                                    try {
                                        // 1. Send Tributes to GY (or ED if Pendulum)
                                        tributes.forEach(tid => {
                                            const tc = get().cards[tid];
                                            const dest = tc.subType?.includes('PENDULUM') ? 'EXTRA_DECK' : 'GRAVEYARD';
                                            // Use fresh state move logic (moveCard handles history)
                                            useGameStore.getState().moveCard(tid, dest);
                                        });

                                        // 2. Refresh State and Select Zone
                                        const s = useGameStore.getState();
                                        const freshEmpty = s.monsterZones.map((v, i) => v === null ? i : -1).filter(i => i !== -1);

                                        if (freshEmpty.length > 0) {
                                            s.startZoneSelection(formatLog('prompt_select_zone_tribute'), (t, i) => t === 'MONSTER_ZONE' && freshEmpty.includes(i), (t, i) => {
                                                const finalState = useGameStore.getState();
                                                // Move from Hand to Field (Normal Summon) -> moveCard handles normalSummonUsed flag
                                                finalState.moveCard(cardId, 'MONSTER_ZONE', i, 'HAND', false, false);
                                                finalState.addLog(formatLog('log_tribute_summon', { card: getCardName(card, finalState.language) }));

                                                useGameStore.setState({ isBatching: false, isHistoryBatching: false });
                                                get().pushHistory(true);
                                                finalState.processPendingEffects();
                                                finalState.processUiQueue();
                                            });
                                        } else {
                                            s.addLog(formatLog('log_tribute_error_zone'));
                                            useGameStore.setState({ isBatching: false });
                                            s.processUiQueue();
                                        }
                                    } catch (e) {
                                        console.error(e);
                                        useGameStore.setState({ isBatching: false });
                                    }
                                } else {
                                    const s = useGameStore.getState();
                                    s.addLog(formatLog('log_select_tribute', { current: (tributes.length + 1).toString(), required: requiredTributes.toString() }));
                                    s.startTargeting(
                                        (c) => (s.monsterZones.includes(c.id) || s.extraMonsterZones.includes(c.id)) && !tributes.includes(c.id),
                                        (tid) => {
                                            tributes.push(tid);
                                            selectNextTribute();
                                        },
                                        'red' // Visual cue for "tribute/graveyard"
                                    );
                                }
                            };
                            selectNextTribute();
                        } else {
                            runStandardEffect();
                        }
                    }
                );
                return; // Stop and wait for selection
            }
        }

        // If not intercepted or condition failed, run standard
        runStandardEffect();

        // Finalize highlight if no async/UI logic was triggered
        if (!get().effectSelectionState.isOpen && !get().targetingState.isOpen && !get().searchState.isOpen && !get().zoneSelectionState.isOpen) {
            get().pushHistory();
            set({ activeEffectCardId: null });
        }
    },

    pushHistory: (force = false) => {
        const state = get();
        // If batching history, do not push yet unless forced.
        if (!force && (
            state.isHistoryBatching ||
            state.isBatching ||
            state.isEffectActivated ||
            state.effectSelectionState.isOpen ||
            state.targetingState.isOpen ||
            state.searchState.isOpen ||
            state.zoneSelectionState.isOpen ||
            state.isPendulumSummoning
        )) return;

        set((state) => {
            // Snapshot
            const { history, ...rest } = state;

            const errorLogStr = formatLog('log_error_condition');
            const materialLogStr = formatLog('log_error_material');
            const arcCrisisFailLogStr = formatLog('log_arc_crisis_fail');
            const returnFromJumpLogStr = formatLog('log_return_from_jump');
            const alreadyAtStepLogStr = formatLog('log_sys_already_at_step');
            const stateNotFoundLogStr = formatLog('log_sys_state_not_found');
            const undoEmptyLogStr = formatLog('log_undo_empty');
            const hoptSuffix = 'の効果は既に使用されています（ターン1回）';

            const cleanLogs = (state.logs || []).filter(l => {
                const isError = l === errorLogStr || l === materialLogStr || l === arcCrisisFailLogStr;
                const isSystem = l === returnFromJumpLogStr || l === alreadyAtStepLogStr || l === stateNotFoundLogStr || l === undoEmptyLogStr || (l.startsWith('ログ #') && l.endsWith('へジャンプ'));
                const isHopt = l.includes(hoptSuffix);
                return !isError && !isSystem && !isHopt;
            });

            const snapshot: Partial<GameState> = {
                deck: state.deck,
                cards: state.cards,
                hand: state.hand,
                graveyard: state.graveyard,
                banished: state.banished,
                extraDeck: state.extraDeck,
                monsterZones: [...state.monsterZones],
                spellTrapZones: [...state.spellTrapZones],
                fieldZone: state.fieldZone,
                extraMonsterZones: [...state.extraMonsterZones],
                lp: state.lp,
                normalSummonUsed: state.normalSummonUsed,
                materials: JSON.parse(JSON.stringify(state.materials)), // Deep copy needed
                logs: cleanLogs,
                turnEffectUsage: { ...state.turnEffectUsage },
                cardFlags: JSON.parse(JSON.stringify(state.cardFlags)),
                pendulumSummonCount: state.pendulumSummonCount,
                pendulumSummonLimit: state.pendulumSummonLimit,
                cardPropertyModifiers: JSON.parse(JSON.stringify(state.cardPropertyModifiers)),
                isLinkSummoningActive: state.isLinkSummoningActive,
                isTellBuffActive: state.isTellBuffActive,
                lastEffectSourceId: state.lastEffectSourceId, // Save this for replay highlighting
                activeEffectCardId: state.activeEffectCardId, // Save active effect card for replay
                logCount: cleanLogs.length, // Store log count instead of full logs array
                fieldColor: state.fieldColor,
                backgroundColor: state.backgroundColor,
                useGradient: state.useGradient,
                ashBlossomSimulationEnabled: state.ashBlossomSimulationEnabled,
                ashBlossomUsed: state.ashBlossomUsed,
                infiniteImpermanenceSimulationEnabled: state.infiniteImpermanenceSimulationEnabled,
                infiniteImpermanenceUsed: state.infiniteImpermanenceUsed,
                drollSimulationEnabled: state.drollSimulationEnabled,
                drollUsed: state.drollUsed,
                drollActive: state.drollActive,
                harmoniaSimulationEnabled: state.harmoniaSimulationEnabled,
                harmoniaUsed: state.harmoniaUsed,
                nibiruSimulationEnabled: state.nibiruSimulationEnabled,
                nibiruUsed: state.nibiruUsed,
                summonCount: state.summonCount,
                impulseSimulationEnabled: state.impulseSimulationEnabled,
                impulseUsed: state.impulseUsed,
                selectedDeckCardId: state.selectedDeckCardId,
                beyondLockActive: state.beyondLockActive,
                ftkModeActive: state.ftkModeActive,
                opponentLp: state.opponentLp,
                ftkVictory: state.ftkVictory,
            };

            const newHistory = [...(state.history || []), snapshot];
            if (newHistory.length > 1000) newHistory.shift(); // Increased limit to 1000 for Replay
            return force ? { history: newHistory, activeEffectCardId: null } : { history: newHistory };
        });
    },

    startPendulumSummon: () => {
        const state = get();

        // Harmonia lock check: cannot Pendulum Summon if a monster placed by Harmonia is in the P-zones (0 or 4)
        const harmoniaP1 = state.spellTrapZones[0] && state.cardFlags[state.spellTrapZones[0]]?.includes('isHarmoniaPlaced');
        const harmoniaP2 = state.spellTrapZones[4] && state.cardFlags[state.spellTrapZones[4]]?.includes('isHarmoniaPlaced');
        if (harmoniaP1 || harmoniaP2) {
            state.addLog(state.language === 'ja' ? '調和ノ天救竜の効果でPゾーンにモンスターが置かれているため、P召喚できません。' : 'Cannot Pendulum Summon while a monster placed by Harmonia is in the P-zone.');
            return;
        }

        // Once-per-turn check: pendulumSummonCount >= pendulumSummonLimit (default 1, Zeus/Ark Crisis can increment)
        if (state.pendulumSummonCount >= state.pendulumSummonLimit) {
            state.addLog(formatLog('log_pendulum_limit'));
            return;
        }

        // Get Scales
        // Scales are at 0 and 4.
        const p1Id = state.spellTrapZones[0];
        const p2Id = state.spellTrapZones[4];
        if (!p1Id || !p2Id) return;

        // Get Effective Properties Helper
        const getEffScale = (id: string | null) => {
            if (!id) return 0;
            const mod = state.cardPropertyModifiers[id]?.scale;
            return mod !== undefined ? mod : (state.cards[id].scale || 0);
        };
        const getEffLevel = (id: string) => {
            const mod = state.cardPropertyModifiers[id]?.level;
            return mod !== undefined ? mod : (state.cards[id].level || 0);
        };

        const min = Math.min(getEffScale(p1Id), getEffScale(p2Id));
        const max = Math.max(getEffScale(p1Id), getEffScale(p2Id));

        const handCandidates = state.hand.filter(id => {
            const c = state.cards[id];
            const effLv = getEffLevel(id);
            if (c.cardId === 'c037') {
                const isGilgameshUsed = (state.turnEffectUsage['c017'] || 0) > 0;
                const isZeroKingUsed = (state.turnEffectUsage['c034'] || 0) > 0;
                const isOrthrosHandSSUsed = (state.turnEffectUsage['c011_hand_ss'] || 0) > 0;
                if (isGilgameshUsed || isZeroKingUsed || isOrthrosHandSSUsed) {
                    return false;
                }
            }
            return c.type === 'MONSTER' && effLv > min && effLv < max;
        });

        const edCandidates = state.extraDeck.filter(id => {
            const c = state.cards[id];
            const effLv = getEffLevel(id);
            if (c.cardId === 'c035') {
                return false;
            }
            if (c.cardId === 'c032' && state.turnEffectUsage['c032_cannot_summon']) {
                return false;
            }
            return c.subType?.includes('PENDULUM') && effLv > min && effLv < max;
        });

        const candidates = [...handCandidates, ...edCandidates];

        if (candidates.length === 0) {
            return;
        }

        set({
            isPendulumSummoning: true,
            pendulumCandidates: candidates
        });
    },

    cancelPendulumSummon: () => {
        set({ isPendulumSummoning: false, isPendulumProcessing: false, pendulumCandidates: [] });
    },

    resolvePendulumSelection: (selectedIds) => {
        set({
            isHistoryBatching: true,
            activeEffectCardId: null,
            isPendulumSummoning: false,
            isPendulumProcessing: true,
            pendulumCandidates: []
        });

        if (selectedIds.length === 0) {
            set({ isHistoryBatching: false });
            return;
        }

        const processNext = (remainingIds: string[], placements: { id: string, zoneIndex: number, type: ZoneType }[]) => {
            if (remainingIds.length === 0) {
                // Execute all moves
                const cards = get().cards;
                const sortedPlacements = [...placements].sort((a, b) => {
                    const cA = cards[a.id];
                    const cB = cards[b.id];
                    if (cA.cardId === 'c009' && cB.cardId !== 'c009') return -1;
                    if (cB.cardId === 'c009' && cA.cardId !== 'c009') return 1;
                    if (cA.cardId === 'c013' && cB.cardId !== 'c013') return 1;
                    if (cB.cardId === 'c013' && cA.cardId !== 'c013') return -1;
                    return 0;
                });

                set({ isBatching: true, isHistoryBatching: true });
                try {
                    sortedPlacements.forEach(p => {
                        const fromLoc = get().hand.includes(p.id) ? 'HAND' : 'EXTRA_DECK';
                        // Pass true for skipLog (the 8th argument) to suppress individual logs
                        get().moveCard(p.id, p.type, p.zoneIndex, fromLoc, true, true, 'PENDULUM', true);
                    });

                    const matNames = sortedPlacements.map(p => getCardName(get().cards[p.id], get().language)).join('&');
                    get().addLog(`${matNames}をP召喚`);

                    set((state) => ({ pendulumSummonCount: state.pendulumSummonCount + 1 }));

                    // 1. デメリット解除
                    if (get().beyondLockActive) {
                        set({ beyondLockActive: false });
                    }

                    // 2. 軌跡の魔術師の破壊効果トリガー
                    const state = get();
                    let beyondInstanceId: string | null = null;
                    let beyondEmzIdx: number | null = null;
                    state.extraMonsterZones.forEach((id, i) => {
                        if (id && state.cards[id]?.cardId === 'c038') {
                            beyondInstanceId = id;
                            beyondEmzIdx = i;
                        }
                    });

                    if (beyondInstanceId !== null && beyondEmzIdx !== null) {
                        const linkZones = beyondEmzIdx === 0 ? [0, 2] : [2, 4];
                        const placedInLinkZones = sortedPlacements.filter(p =>
                            p.type === 'MONSTER_ZONE' && linkZones.includes(p.zoneIndex)
                        );

                        if (placedInLinkZones.length === 2) {
                            const getEffLevel = (cId: string) => {
                                const mod = state.cardPropertyModifiers[cId]?.level;
                                return mod !== undefined ? mod : (state.cards[cId].level || 0);
                            };

                            const lvA = getEffLevel(placedInLinkZones[0].id);
                            const lvB = getEffLevel(placedInLinkZones[1].id);

                            if (lvA > 0 && lvB > 0 && lvA !== lvB) {
                                const beyondUsed = (state.turnEffectUsage['c038_destroy'] || 0) > 0;
                                if (!beyondUsed) {
                                    setTimeout(() => {
                                        const sDest = get();
                                        sDest.startEffectSelection(
                                            sDest.language === 'ja'
                                                ? '「軌跡の魔術師」の破壊効果を発動しますか？（フィールドのカード２枚を破壊）'
                                                : 'Activate "Beyond the Pendulum" effect to destroy 2 cards on the field?',
                                            [{ label: sDest.language === 'ja' ? 'はい' : 'Yes', value: 'yes' }, { label: sDest.language === 'ja' ? 'いいえ' : 'No', value: 'no' }],
                                            (choice) => {
                                                if (choice === 'yes') {
                                                    const sTarget1 = get();
                                                    sTarget1.startTargeting(
                                                        (c) => {
                                                            const onField = sTarget1.monsterZones.includes(c.id) ||
                                                                sTarget1.extraMonsterZones.includes(c.id) ||
                                                                sTarget1.spellTrapZones.includes(c.id) ||
                                                                sTarget1.fieldZone === c.id;
                                                            return onField;
                                                        },
                                                        (target1) => {
                                                            const sTarget2 = get();
                                                            sTarget2.startTargeting(
                                                                (c) => {
                                                                    const onField = sTarget2.monsterZones.includes(c.id) ||
                                                                        sTarget2.extraMonsterZones.includes(c.id) ||
                                                                        sTarget2.spellTrapZones.includes(c.id) ||
                                                                        sTarget2.fieldZone === c.id;
                                                                    return onField && c.id !== target1;
                                                                },
                                                                (target2) => {
                                                                    const sFinal = get();
                                                                    sFinal.addTurnEffectUsage('c038_destroy', beyondInstanceId!);

                                                                    const name1 = getCardName(sFinal.cards[target1], sFinal.language);
                                                                    const name2 = getCardName(sFinal.cards[target2], sFinal.language);

                                                                    const destroyCard = (id: string) => {
                                                                        const cDef = sFinal.cards[id];
                                                                        const dest = cDef.subType?.includes('PENDULUM') ? 'EXTRA_DECK' : 'GRAVEYARD';
                                                                        sFinal.moveCard(id, dest, undefined, undefined, false, false, undefined, true);
                                                                    };

                                                                    destroyCard(target1);
                                                                    destroyCard(target2);

                                                                    sFinal.addLog(sFinal.language === 'ja'
                                                                        ? `${name1}＆${name2}を破壊（ビヨンド効果）`
                                                                        : `Destroyed ${name1} & ${name2} (Beyond effect)`);
                                                                    sFinal.pushHistory(true);
                                                                }
                                                            );
                                                        }
                                                    );
                                                } else {
                                                    const sNo = get();
                                                    sNo.addLog(sNo.language === 'ja'
                                                        ? '軌跡の魔術師の破壊効果を発動しませんでした。'
                                                        : 'Did not activate the destruction effect of Beyond the Pendulum.');
                                                }
                                            }
                                        );
                                    }, 100);
                                }
                            }
                        }
                    }
                } finally {
                    set({ isBatching: false, isHistoryBatching: false, isPendulumProcessing: false });
                    get().pushHistory(true);
                    get().processPendingEffects();
                    get().processUiQueue();
                }
                return;
            }

            const currentId = remainingIds[0];
            const state = get();
            const card = state.cards[currentId];
            const isFromExtra = state.extraDeck.includes(currentId);

            // Calculate valid indices
            // Trigger Cut-in for Live Play
            set({ showPendulumCutIn: true });
            setTimeout(() => set({ showPendulumCutIn: false }), 2000);

            let validIndices: { type: ZoneType, index: number }[] = [];
            const emptyMMZs = state.monsterZones.map((v, i) => v === null ? i : -1).filter(i => i !== -1);

            if (isFromExtra) {
                // EMZs (Left=0, Right=1)
                // Rule: If one EMZ is occupied (on field or in current selection), the other is NOT available for P-Summon from Extra.
                const isEMZ0Occupied = state.extraMonsterZones[0] !== null || placements.some(p => p.type === 'EXTRA_MONSTER_ZONE' && p.zoneIndex === 0);
                const isEMZ1Occupied = state.extraMonsterZones[1] !== null || placements.some(p => p.type === 'EXTRA_MONSTER_ZONE' && p.zoneIndex === 1);

                // If neither is occupied, BOTH are valid. If one IS occupied, NEITHER (other) is valid for a NEW placement.
                const anyEMZOccupied = isEMZ0Occupied || isEMZ1Occupied;

                if (!anyEMZOccupied) {
                    if (state.extraMonsterZones[0] === null) validIndices.push({ type: 'EXTRA_MONSTER_ZONE', index: 0 });
                    if (state.extraMonsterZones[1] === null) validIndices.push({ type: 'EXTRA_MONSTER_ZONE', index: 1 });
                } else {
                    // One is already occupied. Check which one.
                    // If EMZ0 is occupied, we cannot use EMZ1 for Extra Deck P-Summon (Standard Rule).
                    // If EMZ1 is occupied, we cannot use EMZ0.
                    // So we add NOTHING to validIndices for EMZs if either is occupied.
                }

                // Linked zones from Link Monsters (Still allowed even if one EMZ is used?)
                // Standard Rule: You can only use one EMZ. Summoning to MMZ via Link Markers is always allowed.
                const checkMarkers = (originType: ZoneType, originIdx: number, markers: string[]) => {
                    const getTargetMMZ = (m: string): number | null => {
                        if (originType === 'EXTRA_MONSTER_ZONE') {
                            if (originIdx === 0) { // Left
                                if (m === 'BOTTOM_LEFT') return 0;
                                if (m === 'BOTTOM') return 1;
                                if (m === 'BOTTOM_RIGHT') return 2;
                            } else { // Right
                                if (m === 'BOTTOM_LEFT') return 2;
                                if (m === 'BOTTOM') return 3;
                                if (m === 'BOTTOM_RIGHT') return 4;
                            }
                        } else { // MMZ
                            if (m === 'LEFT') return originIdx > 0 ? originIdx - 1 : null;
                            if (m === 'RIGHT') return originIdx < 4 ? originIdx + 1 : null;
                        }
                        return null;
                    };
                    markers.forEach(m => {
                        const tid = getTargetMMZ(m);
                        if (tid !== null && state.monsterZones[tid] === null && !placements.some(p => p.type === 'MONSTER_ZONE' && p.zoneIndex === tid)) {
                            if (!validIndices.some(v => v.type === 'MONSTER_ZONE' && v.index === tid)) {
                                validIndices.push({ type: 'MONSTER_ZONE', index: tid });
                            }
                        }
                    });
                };

                state.extraMonsterZones.forEach((id, i) => { if (id && state.cards[id].linkMarkers) checkMarkers('EXTRA_MONSTER_ZONE', i, state.cards[id].linkMarkers!); });
                state.monsterZones.forEach((id, i) => { if (id && state.cards[id].linkMarkers) checkMarkers('MONSTER_ZONE', i, state.cards[id].linkMarkers!); });

            } else {
                // Hand -> Any empty MMZ
                validIndices = emptyMMZs.filter(i => !placements.some(p => p.type === 'MONSTER_ZONE' && p.zoneIndex === i))
                    .map(i => ({ type: 'MONSTER_ZONE', index: i }));
            }

            if (validIndices.length === 0) {
                processNext(remainingIds.slice(1), placements);
                return;
            }

            // Prompt for zone
            state.startZoneSelection(
                formatLog('prompt_select_zone_for_card', { card: getCardName(card, get().language) }),
                (t, i) => validIndices.some(v => v.type === t && v.index === i),
                (t, i) => {
                    processNext(remainingIds.slice(1), [...placements, { id: currentId, zoneIndex: i, type: t }]);
                }
            );
        };

        processNext(selectedIds, []);
    },

    undo: () => {
        const state = get();
        if (!state.history || state.history.length === 0) {
            get().addLog(formatLog('log_undo_empty'));
            return;
        }

        const isSystemOrErrorLog = (l: string) => {
            const errorLogStr = formatLog('log_error_condition');
            const materialLogStr = formatLog('log_error_material');
            const arcCrisisFailLogStr = formatLog('log_arc_crisis_fail');
            const returnFromJumpLogStr = formatLog('log_return_from_jump');
            const alreadyAtStepLogStr = formatLog('log_sys_already_at_step');
            const stateNotFoundLogStr = formatLog('log_sys_state_not_found');
            const undoEmptyLogStr = formatLog('log_undo_empty');
            const hoptSuffix = 'の効果は既に使用されています（ターン1回）';
            return l === errorLogStr || l === materialLogStr || l === arcCrisisFailLogStr ||
                l === returnFromJumpLogStr || l === alreadyAtStepLogStr || l === stateNotFoundLogStr || l === undoEmptyLogStr ||
                (l.startsWith('ログ #') && l.endsWith('へジャンプ')) || l.includes(hoptSuffix);
        };

        // Current log count (excluding transient/system logs)
        const cleanCurrentLogs = (state.logs || []).filter(l => !isSystemOrErrorLog(l));
        const currentLogCount = cleanCurrentLogs.length;

        // Walk backwards through history to find the FIRST snapshot that has FEWER logs than current.
        // This effectively reverts the game to the state BEFORE the last log entry was added.
        let targetIndex = state.history.length - 1;
        while (targetIndex >= 0) {
            const snap = state.history[targetIndex];
            const snapLogCount = snap.logs
                ? snap.logs.filter((l: string) => !isSystemOrErrorLog(l)).length
                : (snap.logCount ?? 0);
            if (snapLogCount < currentLogCount) break;
            targetIndex--;
        }

        // If no state has fewer logs, we can't undo a full logical step, 
        // just take the previous snapshot if available.
        if (targetIndex < 0) {
            targetIndex = state.history.length - 1;
        }

        const previous = state.history[targetIndex];
        const newHistory = state.history.slice(0, targetIndex);

        const allKnownLogs = state.replayOriginalLogs
            || (state.jumpHistory.length > 0 && state.jumpHistory[0].logs)
            || state.logs
            || [];
        const cleanKnownLogs = allKnownLogs.filter((l: string) => !isSystemOrErrorLog(l));
        const chronologicalKnownLogs = [...cleanKnownLogs].reverse();
        const prevLogCount = previous.logs
            ? previous.logs.filter((l: string) => !isSystemOrErrorLog(l)).length
            : (previous.logCount ?? 0);
        const restoredLogs = previous.logs
            ? previous.logs.filter((l: string) => !isSystemOrErrorLog(l))
            : chronologicalKnownLogs.slice(0, prevLogCount).reverse();

        const restoredCards = previous.cards ? { ...state.cards, ...previous.cards } : state.cards;

        set({
            ...previous,
            cards: restoredCards,
            logs: restoredLogs,
            history: newHistory,
            // Ensure UI states are reset to clean
            isDragging: false,
            activeDragId: null,
            searchState: { isOpen: false, filter: null, onSelect: null, prompt: undefined, source: undefined },
            effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
            targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
            zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null },
            modalQueue: [],
            pendingChain: [],
            isBatching: false,
            activeEffectCardId: null,
            currentStepIndex: -1, // Reset currentStepIndex on undo
        });
    },

    returnFromJump: () => {
        const state = get();
        if (state.jumpHistory.length === 0) return;

        const previousState = state.jumpHistory[state.jumpHistory.length - 1];
        const newJumpHistory = state.jumpHistory.slice(0, -1);

        set({
            ...previousState,
            // Explicitly restore critical state references if needed, but spread matches structure
            jumpHistory: newJumpHistory,
            // Ensure UI cleans up
            isReplaying: false,
            currentStepIndex: -1,
            // Clean UI
            isDragging: false,
            activeDragId: null,
            searchState: { isOpen: false, filter: null, onSelect: null, prompt: undefined, source: undefined },
            effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
            targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
            zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null },
            modalQueue: [],
            pendingChain: [],
            isBatching: false,
        });
        get().addLog(formatLog('log_return_from_jump'));
    },

    jumpToLog: (logIndex: number) => {
        const state = get();
        // If replaying, stop it immediately
        if (state.isReplaying) {
            get().stopReplay();
        }

        const isSystemOrErrorLog = (l: string) => {
            const errorLogStr = formatLog('log_error_condition');
            const materialLogStr = formatLog('log_error_material');
            const arcCrisisFailLogStr = formatLog('log_arc_crisis_fail');
            const returnFromJumpLogStr = formatLog('log_return_from_jump');
            const alreadyAtStepLogStr = formatLog('log_sys_already_at_step');
            const stateNotFoundLogStr = formatLog('log_sys_state_not_found');
            const undoEmptyLogStr = formatLog('log_undo_empty');
            const hoptSuffix = 'の効果は既に使用されています（ターン1回）';
            return l === errorLogStr || l === materialLogStr || l === arcCrisisFailLogStr ||
                l === returnFromJumpLogStr || l === alreadyAtStepLogStr || l === stateNotFoundLogStr || l === undoEmptyLogStr ||
                (l.startsWith('ログ #') && l.endsWith('へジャンプ')) || l.includes(hoptSuffix);
        };

        // Ensure latest live state is captured in history before jumping for the first time
        const preJumpState = get();
        if (preJumpState.currentStepIndex < 0 && !preJumpState.isHistoryBatching && preJumpState.jumpHistory.length === 0) {
            const cleanLiveLogs = (preJumpState.logs || []).filter(l => !isSystemOrErrorLog(l));
            const lastSnap = preJumpState.history[preJumpState.history.length - 1];
            const lastSnapLogCount = lastSnap
                ? (lastSnap.logs ? lastSnap.logs.filter((l: string) => !isSystemOrErrorLog(l)).length : (lastSnap.logCount ?? 0))
                : -1;
            if (cleanLiveLogs.length > lastSnapLogCount) {
                get().pushHistory(true);
            }
        }

        const freshState = get();
        const fullHistory = (freshState.jumpHistory.length > 0 && freshState.jumpHistory[0].history)
            ? freshState.jumpHistory[0].history
            : (freshState.historySource || [...(freshState.history || [])]);

        if (fullHistory.length === 0) {
            freshState.addLog(formatLog('log_sys_state_not_found'));
            return;
        }

        // Determine complete logs to preserve (filtered of transient/system logs)
        const rawAllLogs = freshState.replayOriginalLogs
            || (freshState.jumpHistory.length > 0 && freshState.jumpHistory[0].logs)
            || fullHistory[fullHistory.length - 1]?.logs
            || freshState.logs
            || [];
        const allLogs = rawAllLogs.filter((l: string) => !isSystemOrErrorLog(l));
        const startingHandCount = allLogs.filter((l: string) => l.startsWith('初動：')).length;

        // logIndex < 0 means jumping to starting hand state ("初動：")
        const targetLogNumber = logIndex < 0
            ? startingHandCount
            : startingHandCount + logIndex + 1;

        const getSnapLogCount = (h: any) => {
            if (Array.isArray(h.logs)) {
                return h.logs.filter((l: string) => !isSystemOrErrorLog(l)).length;
            }
            return h.logCount ?? 0;
        };

        // Find the snapshot corresponding to targetLogNumber
        // 1. Try exact match first: first snapshot where log count === targetLogNumber
        let targetState: any = fullHistory.find(h => getSnapLogCount(h) === targetLogNumber);

        // 2. If not found (e.g. multiple logs were added in a single step), find first snapshot where count >= targetLogNumber
        if (!targetState) {
            targetState = fullHistory.find(h => getSnapLogCount(h) >= targetLogNumber);
        }

        // 3. Fallback: If targetLogNumber is beyond all snapshots, use the last snapshot
        if (!targetState) {
            targetState = fullHistory[fullHistory.length - 1];
        }

        if (targetState) {
            const historyIndex = fullHistory.indexOf(targetState);

            const currentSnapshot: Partial<GameState> = {
                deck: freshState.deck,
                hand: freshState.hand,
                graveyard: freshState.graveyard,
                banished: freshState.banished,
                extraDeck: freshState.extraDeck,
                monsterZones: [...freshState.monsterZones],
                spellTrapZones: [...freshState.spellTrapZones],
                fieldZone: freshState.fieldZone,
                extraMonsterZones: [...freshState.extraMonsterZones],
                lp: freshState.lp,
                normalSummonUsed: freshState.normalSummonUsed,
                materials: JSON.parse(JSON.stringify(freshState.materials)),
                logs: [...allLogs],
                turnEffectUsage: { ...freshState.turnEffectUsage },
                cardFlags: JSON.parse(JSON.stringify(freshState.cardFlags)),
                pendulumSummonCount: freshState.pendulumSummonCount,
                pendulumSummonLimit: freshState.pendulumSummonLimit,
                cardPropertyModifiers: JSON.parse(JSON.stringify(freshState.cardPropertyModifiers)),
                isLinkSummoningActive: freshState.isLinkSummoningActive,
                isTellBuffActive: freshState.isTellBuffActive,
                lastEffectSourceId: freshState.lastEffectSourceId,
                activeEffectCardId: freshState.activeEffectCardId,
                fieldColor: freshState.fieldColor,
                backgroundColor: freshState.backgroundColor,
                useGradient: freshState.useGradient,
                ashBlossomUsed: freshState.ashBlossomUsed,
                infiniteImpermanenceUsed: freshState.infiniteImpermanenceUsed,
                ftkModeActive: freshState.ftkModeActive,
                opponentLp: freshState.opponentLp,
                ftkVictory: freshState.ftkVictory,
                history: fullHistory
            };

            const newHistory = fullHistory.slice(0, historyIndex >= 0 ? historyIndex : fullHistory.length);
            const rawRestoredCards = targetState.cards ? { ...freshState.cards, ...targetState.cards } : freshState.cards;
            const restoredCards: { [id: string]: Card } = {};
            Object.entries(rawRestoredCards || {}).forEach(([id, card]: [string, any]) => {
                if (!card) return;
                const dbDef = (card.cardId && CARD_DATABASE[card.cardId]) ? CARD_DATABASE[card.cardId] : null;
                restoredCards[id] = {
                    ...(dbDef || {}),
                    ...card,
                    imageUrl: card.imageUrl || dbDef?.imageUrl,
                    name: card.name || dbDef?.name || '',
                    nameJa: card.nameJa || dbDef?.nameJa || '',
                    description: card.description || dbDef?.description || '',
                    descriptionJa: card.descriptionJa || dbDef?.descriptionJa || '',
                };
            });

            const actualLogCount = getSnapLogCount(targetState);
            const chronologicalAllLogs = [...allLogs].reverse();
            const restoredLogs = Array.isArray(targetState.logs)
                ? targetState.logs.filter((l: string) => !isSystemOrErrorLog(l))
                : chronologicalAllLogs.slice(0, actualLogCount).reverse();

            set({
                ...targetState,
                cards: restoredCards,
                logs: restoredLogs,
                history: newHistory,
                historySource: fullHistory,
                jumpHistory: [...freshState.jumpHistory, currentSnapshot],
                // Clean UI
                isDragging: false,
                activeDragId: null,
                searchState: { isOpen: false, filter: null, onSelect: null, prompt: undefined, source: undefined },
                effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
                targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
                zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null },
                modalQueue: [],
                pendingChain: [],
                isBatching: false,
                activeEffectCardId: null,
                currentStepIndex: historyIndex,
                isReplaying: false,
                replayAnimations: null,
                activeReplayCardId: null,
                activeReplayInstanceId: null,
                activeReplayZone: null,
                activeReplayEffectType: null
            });
            const jumpLabel = logIndex < 0 ? '0' : (logIndex + 1).toString();
            get().addLog(formatLog('log_replay_jump', { index: jumpLabel }));
        } else {
            if (freshState.logs.length === targetLogNumber) {
                get().addLog(formatLog('log_sys_already_at_step'));
            } else {
                get().addLog(formatLog('log_sys_state_not_found'));
            }
        }
    },

    setReplaySpeed: (speed) => set({ replaySpeed: speed }),
    setActiveEffectCard: (cardId) => set({ activeEffectCardId: cardId }),
    stopReplay: () => {
        set({
            isReplaying: false,
            activeEffectCardId: null,
            showPendulumCutIn: false,
            showAshBlossomCutIn: false,
            showInfiniteImpermanenceCutIn: false,
            showImpulseCutIn: false,
            showDrollCutIn: false,
            showNibiruCutIn: false,
            showHarmoniaCutIn: false,
            replayAnimations: null,
            activeReplayCardId: null,
            activeReplayInstanceId: null,
            activeReplayZone: null,
            activeReplayEffectType: null,
        });
    },
    replay: async (startIndex?: number, skipSnapshot = false) => {
        const state = get();
        if (state.isReplaying) return;

        // Ensure the latest action is captured in history before starting replay if not jumping/replaying
        if (typeof startIndex !== 'number' && state.currentStepIndex < 0 && !skipSnapshot && !state.isHistoryBatching) {
            get().pushHistory();
        }

        const freshState = get();

        // Get complete history
        const fullHistory = (freshState.jumpHistory.length > 0 && freshState.jumpHistory[0].history)
            ? freshState.jumpHistory[0].history
            : (freshState.historySource || freshState.history || []);

        if (fullHistory.length === 0) return;

        const errorLogStr = formatLog('log_error_condition');
        const materialLogStr = formatLog('log_error_material');
        const arcCrisisFailLogStr = formatLog('log_arc_crisis_fail');
        const returnFromJumpLogStr = formatLog('log_return_from_jump');
        const alreadyAtStepLogStr = formatLog('log_sys_already_at_step');
        const stateNotFoundLogStr = formatLog('log_sys_state_not_found');
        const undoEmptyLogStr = formatLog('log_undo_empty');
        const hoptSuffix = 'の効果は既に使用されています（ターン1回）';

        const isSystemOrErrorLog = (l: string) => {
            const isError = l === errorLogStr || l === materialLogStr || l === arcCrisisFailLogStr;
            const isSystem = l === returnFromJumpLogStr || l === alreadyAtStepLogStr || l === stateNotFoundLogStr || l === undoEmptyLogStr || (l.startsWith('ログ #') && l.endsWith('へジャンプ'));
            const isHopt = l.includes(hoptSuffix);
            return isError || isSystem || isHopt;
        };

        const getStepLogCount = (s: any): number => {
            if (!s) return 0;
            if (typeof s.logCount === 'number') return s.logCount;
            if (Array.isArray(s.logs)) return s.logs.filter((l: string) => !isSystemOrErrorLog(l)).length;
            return 0;
        };

        // Store current visual settings to maintain them during replay
        const currentBgColor = freshState.backgroundColor;
        const currentFieldColor = freshState.fieldColor;
        const currentUseGradient = freshState.useGradient;

        // Store original logs (excluding transient system/jump logs) so we don't accidentally wipe them out during replay steps
        const rawOriginalLogs = freshState.replayOriginalLogs
            || (freshState.jumpHistory.length > 0 && freshState.jumpHistory[0].logs)
            || fullHistory[fullHistory.length - 1]?.logs
            || [...freshState.logs];
        const originalLogs = rawOriginalLogs.filter((l: string) => !isSystemOrErrorLog(l));

        // Chronological logs (oldest to newest) for accurate step slicing
        const chronologicalLogs = [...originalLogs].reverse();

        // Determine starting step index
        let startStep = 0;
        if (typeof startIndex === 'number') {
            startStep = Math.max(0, Math.min(startIndex, fullHistory.length - 1));
        } else if (freshState.currentStepIndex >= 0 && freshState.currentStepIndex < fullHistory.length - 1) {
            startStep = freshState.currentStepIndex;
        }

        const isResumingFromMid = startStep > 0;
        const initialLogCount = isResumingFromMid
            ? getStepLogCount(fullHistory[startStep])
            : getStepLogCount(fullHistory[0]);
        const initialLogs = chronologicalLogs.slice(0, initialLogCount).reverse();

        set({
            ...(isResumingFromMid ? fullHistory[startStep] : fullHistory[0]),
            backgroundColor: currentBgColor,
            fieldColor: currentFieldColor,
            useGradient: currentUseGradient,
            isReplaying: true,
            logs: initialLogs,
            currentStepIndex: startStep,
            replayOriginalLogs: originalLogs,
            historySource: fullHistory,
            replayAnimations: null,
            activeReplayCardId: null,
            activeReplayInstanceId: null,
            activeReplayZone: null,
            activeReplayEffectType: null,
        });

        // Helper: wait specified ms but stop immediately if replay is cancelled
        const waitReplay = (ms: number) => {
            const start = Date.now();
            return new Promise<void>((resolve) => {
                const interval = setInterval(() => {
                    const state = useGameStore.getState();
                    if (!state.isReplaying || Date.now() - start >= ms) {
                        clearInterval(interval);
                        resolve();
                    }
                }, 30);
            });
        };

        // Helper: get zone id string from snapshot state for a given card (including Xyz materials)
        const getZoneIdOfCard = (
            snap: Partial<any>,
            cardId: string,
            visited = new Set<string>()
        ): string | null => {
            if (!snap || visited.has(cardId)) return null;
            visited.add(cardId);
            if (Array.isArray(snap.hand) && snap.hand.includes(cardId)) return 'HAND';
            if (Array.isArray(snap.graveyard) && snap.graveyard.includes(cardId)) return 'GRAVEYARD';
            if (Array.isArray(snap.banished) && snap.banished.includes(cardId)) return 'BANISHED';
            if (Array.isArray(snap.extraDeck) && snap.extraDeck.includes(cardId)) return 'EXTRA_DECK';
            if (Array.isArray(snap.deck) && snap.deck.includes(cardId)) return 'DECK';
            if (snap.fieldZone === cardId) return 'FIELD_ZONE';
            if (Array.isArray(snap.monsterZones)) {
                const idx = snap.monsterZones.indexOf(cardId);
                if (idx !== -1) return `MONSTER_ZONE_${idx}`;
            }
            if (Array.isArray(snap.spellTrapZones)) {
                const idx = snap.spellTrapZones.indexOf(cardId);
                if (idx !== -1) return `SPELL_TRAP_ZONE_${idx}`;
            }
            if (Array.isArray(snap.extraMonsterZones)) {
                const idx = snap.extraMonsterZones.indexOf(cardId);
                if (idx !== -1) return `EXTRA_MONSTER_ZONE_${idx}`;
            }
            if (snap.materials && typeof snap.materials === 'object') {
                for (const [hostId, matIds] of Object.entries(snap.materials)) {
                    if (Array.isArray(matIds) && matIds.includes(cardId)) {
                        return getZoneIdOfCard(snap, hostId, visited);
                    }
                }
            }
            return null;
        };

        // Helper: get DOM rect for a zone by its data-zone-id
        const getZoneRect = (zoneId: string): DOMRect | null => {
            if (typeof document === 'undefined') return null;
            const el = document.querySelector(`[data-zone-id="${zoneId}"]`);
            return el ? el.getBoundingClientRect() : null;
        };

        // Helper: collect all unique card IDs across all zone arrays and Xyz materials in a snapshot
        const getAllZoneCardIds = (snap: Partial<any>): Set<string> => {
            const ids = new Set<string>();
            const add = (v: any) => { if (typeof v === 'string') ids.add(v); };
            snap.hand?.forEach(add);
            snap.graveyard?.forEach(add);
            snap.banished?.forEach(add);
            snap.extraDeck?.forEach(add);
            snap.monsterZones?.forEach(add);
            snap.spellTrapZones?.forEach(add);
            snap.extraMonsterZones?.forEach(add);
            snap.deck?.forEach(add);
            if (snap.fieldZone) ids.add(snap.fieldZone);
            if (snap.materials && typeof snap.materials === 'object') {
                Object.values(snap.materials).forEach((matIds: any) => {
                    if (Array.isArray(matIds)) matIds.forEach(add);
                });
            }
            return ids;
        };

        // Helper: get mid snapshot by moving only a subset of cards from prevSnap to finalSnap
        const getMidSnapshot = (
            prevSnap: any,
            finalSnap: any,
            movedCardIds: Set<string>
        ): any => {
            const mid = JSON.parse(JSON.stringify(prevSnap));
            const arrays = ['hand', 'graveyard', 'banished', 'extraDeck', 'deck', 'monsterZones', 'spellTrapZones', 'extraMonsterZones'];
            
            movedCardIds.forEach(cardId => {
                arrays.forEach(key => {
                    if (Array.isArray(mid[key])) {
                        mid[key] = mid[key].map((x: any) => x === cardId ? null : x);
                        if (['hand', 'graveyard', 'banished', 'extraDeck', 'deck'].includes(key)) {
                            mid[key] = mid[key].filter((x: any) => x !== null && x !== undefined);
                        }
                    }
                });
                if (mid.fieldZone === cardId) {
                    mid.fieldZone = null;
                }

                arrays.forEach(key => {
                    if (Array.isArray(finalSnap[key])) {
                        if (['monsterZones', 'spellTrapZones', 'extraMonsterZones'].includes(key)) {
                            const idx = finalSnap[key].indexOf(cardId);
                            if (idx !== -1) {
                                mid[key][idx] = cardId;
                            }
                        } else {
                            if (finalSnap[key].includes(cardId) && !mid[key].includes(cardId)) {
                                mid[key].push(cardId);
                            }
                        }
                    }
                });
                if (finalSnap.fieldZone === cardId) {
                    mid.fieldZone = cardId;
                }

                if (finalSnap.materials) {
                    if (!mid.materials) mid.materials = {};
                    if (finalSnap.materials[cardId]) {
                        mid.materials[cardId] = [...finalSnap.materials[cardId]];
                    }
                    Object.keys(finalSnap.materials).forEach(parentXyzId => {
                        const finalMats = finalSnap.materials[parentXyzId] || [];
                        if (finalMats.includes(cardId) || (mid.materials[parentXyzId] && mid.materials[parentXyzId].includes(cardId))) {
                            mid.materials[parentXyzId] = [...finalMats];
                        }
                    });
                }
            });

            return mid;
        };

        // Track previous state to detect changes
        let prevPendulumSummonCount = fullHistory[startStep]?.pendulumSummonCount || 0;
        let prevSnapshot: Partial<any> | null = isResumingFromMid ? fullHistory[startStep] : null;

        const loopStart = isResumingFromMid ? startStep + 1 : 0;

        for (let i = loopStart; i < fullHistory.length; i++) {
            if (!get().isReplaying) break; // Allow stop

            const snapshot = fullHistory[i];
            const sZones = snapshot.spellTrapZones;
            const sCount = snapshot.pendulumSummonCount ?? 0;

            const logCount = getStepLogCount(snapshot);
            const currentLogs = Array.isArray(snapshot.logs)
                ? snapshot.logs.filter((l: string) => !isSystemOrErrorLog(l))
                : chronologicalLogs.slice(0, logCount).reverse();
            set({ currentStepIndex: i });

            // --- Detect moved cards FIRST (uses current DOM which hasn't been modified yet) ---
            let moves: import('@/components/ReplayCardAnimationOverlay').ReplayCardMove[] = [];

            if (prevSnapshot) {
                const prevIds = getAllZoneCardIds(prevSnapshot);
                const allCards = get().cards;
                const prevSnap = prevSnapshot!; // safe: guarded by if(prevSnapshot)

                prevIds.forEach(cardId => {
                    const prevZone = getZoneIdOfCard(prevSnap, cardId);
                    const currZone = getZoneIdOfCard(snapshot, cardId);
                    if (prevZone && currZone && prevZone !== currZone && allCards[cardId]) {
                        const fromEl = typeof document !== 'undefined'
                            ? (Array.from(document.querySelectorAll(`[data-card-id="${cardId}"]`)).find(el => !el.closest('.log-area')) as HTMLElement | undefined) || null
                            : null;
                        const fromRect = fromEl
                            ? fromEl.getBoundingClientRect()
                            : getZoneRect(prevZone);
                        const toRect = getZoneRect(currZone);
                        if (fromRect && toRect) {
                            moves.push({ cardId, card: allCards[cardId], fromRect, toRect });
                        }
                    }
                });
            }

            // Filter out P-scale cards that were already on the field from moves animation
            const p1 = sZones ? sZones[0] : null;
            const p4 = sZones ? sZones[4] : null;
            const prevP1 = prevSnapshot?.spellTrapZones ? prevSnapshot.spellTrapZones[0] : null;
            const prevP4 = prevSnapshot?.spellTrapZones ? prevSnapshot.spellTrapZones[4] : null;

            const scaleIdsToKeep = new Set<string>();
            if (p1 && prevP1 === p1) scaleIdsToKeep.add(p1);
            if (p4 && prevP4 === p4) scaleIdsToKeep.add(p4);

            if (scaleIdsToKeep.size > 0) {
                moves = moves.filter(m => !scaleIdsToKeep.has(m.cardId));
            }

            // Detect Pendulum Summon
            if (sCount > prevPendulumSummonCount && p1 && p4) {
                set({ 
                    spellTrapZones: sZones,
                    hand: snapshot.hand
                });
                
                const scaleIds = [p1, p4].filter(Boolean);
                moves = moves.filter(m => !scaleIds.includes(m.cardId));

                set({ showPendulumCutIn: true });
                await waitReplay(1333);
                set({ showPendulumCutIn: false });
                if (!get().isReplaying) break;
            }
            prevPendulumSummonCount = sCount;

            // Detect Opponent Hand Traps / Interruptions Cut-ins from newly added logs (chronological slice)
            const prevLogCount = getStepLogCount(prevSnapshot);
            const currentStepLogCount = logCount;
            const newlyAddedLogs = chronologicalLogs.slice(prevLogCount, currentStepLogCount);

            const isZeusNegate = (l: string) => l.includes("天空王ゼウス") || l.includes("Zeus Ragnarok");

            let cutInToTrigger: string | null = null;
            newlyAddedLogs.forEach(l => {
                if ((l.includes("灰流うらら") || l.includes("Ash Blossom")) && !isZeusNegate(l)) {
                    cutInToTrigger = "ash";
                } else if ((l.includes("泡影") || l.includes("Impermanence")) && !isZeusNegate(l)) {
                    cutInToTrigger = "impermanence";
                } else if ((l.includes("霊王の波動") || l.includes("Dominus Impulse")) && !isZeusNegate(l) && !l.includes("破壊されました") && !l.includes("destroyed")) {
                    cutInToTrigger = "impulse";
                } else if ((l.includes("ニビル") || l.includes("Nibiru")) && !l.includes("無効") && !l.includes("negate")) {
                    cutInToTrigger = "nibiru";
                } else if ((l.includes("ドロール") || l.includes("Droll")) && !l.includes("発動できません") && !l.includes("cannot be activated")) {
                    cutInToTrigger = "droll";
                } else if (!isZeusNegate(l) && !l.includes("バウンス") && !l.includes("魔法・罠ゾーンに置く")) {
                    if (l.includes("調和ノ天救竜を発動") || l.includes("activated Harmonia")) {
                        cutInToTrigger = "harmonia";
                    } else if ((l.includes("ハルモニア効果") || l.includes("Harmonia effect")) && !chronologicalLogs.slice(0, currentStepLogCount).some(x => x !== l && (x.includes("調和ノ天救竜を発動") || x.includes("activated Harmonia")))) {
                        cutInToTrigger = "harmonia";
                    }
                }
            });

            // Trigger Nibiru or Harmonia cut-in BEFORE monsters are moved/wiped from field (visual meteor or dragon appearance before destruction)
            if (cutInToTrigger === "nibiru") {
                set({ showNibiruCutIn: true });
                await waitReplay(1333);
                set({ showNibiruCutIn: false });
                if (!get().isReplaying) break;
                cutInToTrigger = null; // Consumed so it does not trigger again after moves
            } else if (cutInToTrigger === "harmonia") {
                set({ showHarmoniaCutIn: true });
                await waitReplay(1333);
                set({ showHarmoniaCutIn: false });
                if (!get().isReplaying) break;
                cutInToTrigger = null; // Consumed so it does not trigger again after moves
            }

            // Skip completely redundant/duplicate history snapshots (same logs, no moves, no cut-in)
            if (prevSnapshot && currentStepLogCount === prevLogCount && moves.length === 0 && !cutInToTrigger) {
                prevSnapshot = snapshot;
                continue;
            }

            // Dynamically calculate speed based on current state setting
            const currentSpeed = get().replaySpeed || 1;
            const totalStepTime = 1000 / currentSpeed;
            const currentAnimDuration = Math.floor(totalStepTime * 0.7); // 70% of step time for smooth flying
            const currentPauseDuration = Math.floor(totalStepTime * 0.3);

            // Group moves by target group zone and overlay relationship
            let moveGroups: import('@/components/ReplayCardAnimationOverlay').ReplayCardMove[][] = [];
            if (moves.length > 0) {
                const getGroupZone = (m: any): string => {
                    const zone = getZoneIdOfCard(snapshot, m.cardId);
                    if (!zone) return 'UNKNOWN';
                    if (zone.startsWith('MONSTER_ZONE') || zone.startsWith('EXTRA_MONSTER_ZONE')) return 'MONSTER';
                    if (zone.startsWith('SPELL_TRAP_ZONE') || zone === 'FIELD_ZONE') return 'SPELL_TRAP';
                    return zone; // HAND, GRAVEYARD, BANISHED, EXTRA_DECK, DECK
                };

                const zoneGroups: { [key: string]: typeof moves } = {};
                moves.forEach(m => {
                    const gz = getGroupZone(m);
                    if (!zoneGroups[gz]) zoneGroups[gz] = [];
                    zoneGroups[gz].push(m);
                });

                const getXyzMaterials = (cId: string): string[] => {
                    const matsPrev = prevSnapshot?.materials?.[cId] || [];
                    const matsCurr = snapshot.materials?.[cId] || [];
                    return Array.from(new Set([...matsPrev, ...matsCurr]));
                };

                let tempGroups = Object.values(zoneGroups);
                let merged = true;
                while (merged) {
                    merged = false;
                    for (let j = 0; j < tempGroups.length; j++) {
                        for (let k = j + 1; k < tempGroups.length; k++) {
                            const groupJ = tempGroups[j];
                            const groupK = tempGroups[k];

                            const shouldMerge = groupJ.some(m => {
                                const mats = getXyzMaterials(m.cardId);
                                return groupK.some(mk => mats.includes(mk.cardId));
                            }) || groupK.some(m => {
                                const mats = getXyzMaterials(m.cardId);
                                return groupJ.some(mj => mats.includes(mj.cardId));
                            });

                            if (shouldMerge) {
                                tempGroups[j] = [...groupJ, ...groupK];
                                tempGroups.splice(k, 1);
                                merged = true;
                                break;
                            }
                        }
                        if (merged) break;
                    }
                }
                moveGroups = tempGroups;

                // Ensure leaving field / cost to GY/BANISHED/EXTRA_DECK animates BEFORE adding to HAND, which animates BEFORE entering field (MONSTER/STZ)
                moveGroups.sort((groupA, groupB) => {
                    const getPriority = (group: import('@/components/ReplayCardAnimationOverlay').ReplayCardMove[]) => {
                        const firstMove = group[0];
                        if (!firstMove) return 0;
                        const zone = getZoneIdOfCard(snapshot, firstMove.cardId);
                        if (!zone) return 0;
                        if (zone === 'GRAVEYARD' || zone === 'BANISHED' || zone === 'EXTRA_DECK') {
                            return 0; // Leaving field / Xyz detach cost comes first
                        }
                        if (zone === 'HAND' || zone === 'DECK') {
                            return 1; // Search / recovery to hand or deck comes second
                        }
                        return 2; // Entering field (summon / place) comes last
                    };
                    return getPriority(groupA) - getPriority(groupB);
                });
            }

            // Detect active effect card from log or snapshot
            let matchedCardId: string | null = null;
            let foundInstanceId: string | null = null;

            const abbrevMap: { [key: string]: string[] } = {
                'c001': ['灰流うらら', 'うらら', 'Ash Blossom'],
                'c002': ['無限泡影', '泡影', 'Infinite Impermanence'],
                'c003': ['ドロール＆ロックバード', 'ドロール', 'Droll & Lock Bird'],
                'c004': ['ケプラー', 'Kepler'],
                'c005': ['地獄門の契約書', '地獄門', 'Dark Contract with the Gate', 'Gate'],
                'c006': ['魔神王の契約書', '魔神王', 'Dark Contract with the Swamp King', 'Swamp King'],
                'c007': ['烈火王テムジン', 'テムジン', 'Flame King Genghis', 'Genghis'],
                'c008': ['アビス・ラグナロク', 'アビスラグナロク', 'アビス', 'Abyss Ragnarok'],
                'c009': ['コペルニクス', 'Copernicus'],
                'c010': ['トーマス', 'Thomas'],
                'c011': ['オルトロス', 'Orthros'],
                'c012': ['カウント・サーベイヤー', 'カウントサーベイヤー', 'Count Surveyor'],
                'c013': ['グリフォン', 'Gryphon'],
                'c014': ['スケール・サーベイヤー', 'スケールサーベイヤー', 'Scale Surveyor'],
                'c015': ['ネクロ・スライム', 'ネクロスライム', 'Necro Slime'],
                'c016': ['戦乙女の契約書', '戦乙女', 'Dark Contract with the Witch', 'Witch'],
                'c017': ['深淵王ビルガメス', 'ビルガメス', 'ギルガメッシュ', '深淵王', 'Abyss King Gilgamesh', 'Gilgamesh'],
                'c018': ['赦俿王デス・マキナ', 'デス・マキナ', 'デスマキナ', 'Deus Machinex'],
                'c019': ['烈火大王エグゼクティブ・テムジン', '大王テムジン', 'エグゼクティブ・テムジン', 'High Flame King Genghis', 'High King Temujin'],
                'c020': ['呪血王サイフリート', 'サイフリート', 'Cursed King Siegfried', 'Siegfried'],
                'c021': ['狙撃王テル', 'テル', 'Marksman King Tell', 'Tell'],
                'c022': ['怒濤王シーザー', 'シーザー', 'Wave King Caesar', 'Caesar'],
                'c023': ['怒濤大王エグゼクティブ・シーザー', '大王シーザー', 'エグゼクティブ・シーザー', 'Wave Oblivion King Caesar Ragnarok', 'High King Caesar'],
                'c024': ['常闇の契約書', '常闇', 'Dark Contract with the Eternal Darkness'],
                'c025': ['智天の新星王ソロモン', '智慧王ソロモン', 'ソロモン', 'Solomon'],
                'c026': ['創始王クロヴィス', 'クロヴィス', 'Clovis'],
                'c027': ['聖槍王アルフレッド', 'アルフレッド', 'Alfred'],
                'c028': ['天空王ゼウス・ラグナロク', 'ゼウス・ラグナロク', 'ゼウス', 'Zeus Ragnarok'],
                'c029': ['クライシス・アーク', 'アーク・クライシス', 'アーククライシス', 'Crisis Ark', 'Ark Crisis'],
                'c030': ['零死王ゼロ・マキナ', 'ゼロ・マキナ', 'ゼロマキナ', '零死王', 'Zero Machinex'],
                'c031': ['DDDヘッドハント', 'ヘッドハント', 'Headhunt'],
                'c032': ['ランス・ソルジャー', 'ランスソルジャー', 'Lance Soldier'],
                'c033': ['ディフェンス・ソルジャー', 'ディフェンスソルジャー', 'Defense Soldier'],
                'c034': ['零王の契約書', '零王', 'Dark Contract with the Zero King'],
                'c035': ['死偉王ヘル・アーマゲドン', '白アーマゲドン', 'ヘル・アーマゲドン', 'Bright Armageddon'],
                'c036': ['ワン・フォー・ワン', 'One for One'],
                'c037': ['マルチャミー・フワロス', 'フワロス', 'Fuwalos'],
                'c038': ['軌跡の魔術師', 'ビヨンド・ザ・ペンデュラム', 'ビヨンド', 'Beyond the Pendulum'],
                'c039': ['ヴァイス・テュポーン', 'ヴァイステュポーン', 'Vice Typhon'],
                'c040': ['DDリビルド', '契約書のリビルド', 'リビルド', 'DD Rebuild', 'Dark Contract Rebuild'],
                'c041': ['疾風大王エグゼクティブ・アレクサンダー', '大王アレクサンダー', 'エグゼクティブ・アレクサンダー', 'High Gust King Alexander', 'High King Alexander'],
                'c042': ['ナイトメア・スローン', 'スローン', 'Nightmare Throne', 'Throne'],
                'c043': ['ダーク・オカルティズム', '異次元の契約書', 'オカルティズム', 'Dark Occultism', 'Dark Contract with the Different Dimension'],
                'c044': ['双暁王カリ・ユガ', 'カリ・ユガ', 'カリユガ', 'Kali Yuga'],
                'c045': ['調和ノ天救竜', 'ハルモニア', 'Harmonia'],
                'c046': ['魔界特派員デスキャスター', 'デスキャスター', 'Muckraker From the Underworld', 'Muckraker'],
                'c047': ['グラヴィティ・コントローラー', 'グラコン', 'Gravity Controller']
            };

            const getCardIdFromLog = (logText: string): string | null => {
                if (!logText) return null;

                // Exclude opponent interruption logs that target player cards
                if (
                    logText.includes('ハルモニア効果') || logText.includes('Harmonia effect') ||
                    logText.includes('パックビット効果') || logText.includes('Packbit effect') ||
                    logText.includes('馬龍効果') || logText.includes('Baryon effect') ||
                    logText.includes('調和ノ天救竜を発動') || logText.includes('activated Harmonia') ||
                    logText.includes('原始生命態ニビル') || logText.includes('Nibiru') ||
                    logText.includes('ドロール＆ロックバード') || logText.includes('Droll')
                ) {
                    return null;
                }

                // Special Case 1: Gilgamesh (c017) scale placement effect
                if (logText.includes('をセッティング（1000ダメージ）') || logText.includes('Set Scales:')) {
                    return 'c017';
                }

                // Special Case 2: Necro Slime (c015) / Vice Typhon (c039) GY Fusion effect
                if ((logText.includes('を融合召喚') || logText.includes('Fusion Summoned')) && !logText.includes('効果') && !logText.includes('effect')) {
                    if (prevSnapshot?.graveyard && snapshot.banished && snapshot.cards) {
                        const banishedFromGy = snapshot.banished.filter((id: string) => prevSnapshot!.graveyard!.includes(id));
                        const necro = banishedFromGy.find((id: string) => (snapshot.cards?.[id]?.cardId || get().cards[id]?.cardId) === 'c015');
                        if (necro) return 'c015';
                        const typhon = banishedFromGy.find((id: string) => (snapshot.cards?.[id]?.cardId || get().cards[id]?.cardId) === 'c039');
                        if (typhon) return 'c039';
                    }
                    return null;
                }

                // Special Case 3: Count Surveyor (c012) hand SS effect with discard cost
                if (
                    (logText.includes('カウント・サーベイヤー') || logText.includes('Count Surveyor')) &&
                    (logText.includes('特殊召喚') || logText.includes('Special Summoned')) &&
                    (logText.includes('コスト：') || logText.includes('Cost:'))
                ) {
                    return 'c012';
                }

                const hasNegationOrFailure =
                    logText.includes('できません') ||
                    logText.includes('満たしていません') ||
                    logText.includes('しませんでした') ||
                    logText.includes('ないため');
                if (hasNegationOrFailure) return null;

                // Priority 1: Check if there is an activator card mentioned within parentheses with "effect" or "効果"
                // Handles both "（ケプラー効果）" and "（零王効果：ケプラーを破壊）" / "（DDD狙撃王テル効果：コスト・...）"
                const parenRegex = /[（\(]([^）\)]*?(?:効果|effect)[^）\)]*?)[）\)]/i;
                const parenMatch = logText.match(parenRegex);
                if (parenMatch) {
                    const insideParen = parenMatch[1];
                    const effectPart = insideParen.split(/[：:]/).find(part => part.includes('効果') || /effect/i.test(part)) || insideParen;
                    let matchedId: string | null = null;
                    let maxLen = 0;
                    Object.keys(abbrevMap).forEach(cardId => {
                        abbrevMap[cardId].forEach(name => {
                            if (effectPart.includes(name) && name.length > maxLen) {
                                maxLen = name.length;
                                matchedId = cardId;
                            }
                        });
                    });
                    if (matchedId) return matchedId;
                }

                // Remove parentheses content completely before normal matching to avoid matching search targets/costs
                const cleanText = logText.replace(/[（\(][^）\)]*?[）\)]/g, '');

                // Priority 2: Look for "[CardName]の効果" or "[CardName]効果" or "Activated [CardName]" in the cleaned text
                let bestCardId: string | null = null;
                let longestMatchLength = 0;

                Object.keys(abbrevMap).forEach(cardId => {
                    abbrevMap[cardId].forEach(name => {
                        const effectKeywords = [
                            `${name}効果`,
                            `${name}の効果`,
                            `「${name}」の効果`,
                            `${name}のP効果`,
                            `${name}のモンスター効果`,
                            `${name}を発動`,
                            `「${name}」を発動`,
                            `${name} effect`,
                            `effect of ${name}`,
                            `effect of "${name}"`,
                            `Activated ${name}`,
                            `Activated "${name}"`
                        ];
                        const isSpecificEffect = effectKeywords.some(kw => cleanText.includes(kw));
                        if (isSpecificEffect && name.length > longestMatchLength) {
                            longestMatchLength = name.length;
                            bestCardId = cardId;
                        }
                    });
                });

                if (bestCardId) return bestCardId;

                // Priority 2.5: Explicit P-zone placement by effect ("アーククライシスをPゾーンに置く" / "白アーマゲドンをPゾーンに置く" / "ゼロ・マキナをPゾーンに置く")
                if (cleanText.includes('をPゾーンに置く') || cleanText.includes('in P-Zone')) {
                    Object.keys(abbrevMap).forEach(cardId => {
                        abbrevMap[cardId].forEach(name => {
                            if (cleanText.includes(name) && name.length > longestMatchLength) {
                                longestMatchLength = name.length;
                                bestCardId = cardId;
                            }
                        });
                    });
                    if (bestCardId) return bestCardId;
                }

                return null;
            };

            // Determine activator card strictly from newlyAddedLogs of this step first
            if (newlyAddedLogs.length > 0) {
                for (let lIdx = newlyAddedLogs.length - 1; lIdx >= 0; lIdx--) {
                    const cId = getCardIdFromLog(newlyAddedLogs[lIdx]);
                    if (cId) {
                        matchedCardId = cId;
                        break;
                    }
                }
            }

            // Target detection for Infinite Impermanence / Impulse negation log
            if (!matchedCardId && newlyAddedLogs.length > 0) {
                const negLog = newlyAddedLogs.find(l => l.includes('泡影') || l.includes('Impermanence') || l.includes('霊王の波動') || l.includes('Dominus Impulse'));
                if (negLog) {
                    const negMatch = negLog.match(/^(.*?)(?:の効果が無効|'s effect was negated)/);
                    if (negMatch) {
                        const targetName = negMatch[1].trim();
                        for (const cId of Object.keys(abbrevMap)) {
                            if (abbrevMap[cId].some(n => targetName.includes(n))) {
                                matchedCardId = cId;
                                break;
                            }
                        }
                        if (!matchedCardId) {
                            const allCards = snapshot.cards || get().cards;
                            for (const [, c] of Object.entries(allCards as { [key: string]: Card })) {
                                if ((c.nameJa && targetName.includes(c.nameJa)) || (c.name && targetName.includes(c.name))) {
                                    matchedCardId = c.cardId;
                                    break;
                                }
                            }
                        }
                    }
                }
            }

            // Check snapshot.activeEffectCardId ONLY if this step actually has an effect activation log (or negation cut-in),
            // AND verify it matches matchedCardId if getCardIdFromLog already identified the card.
            const isPureSummonOrPlaceWithoutEffect = newlyAddedLogs.length > 0 && newlyAddedLogs.every(l => {
                const isSimpleMove =
                    l.includes('通常召喚') || l.includes('Normal Summoned') ||
                    l.includes('Pスケールにセッティング') || l.includes('Set Scale') ||
                    l.includes('魔法＆罠ゾーンにセット') ||
                    l.includes('フィールドゾーンに発動') ||
                    ((l.includes('魔法＆罠ゾーンに発動') || l.includes('Activated ')) && !l.includes('効果') && !l.includes('effect')) ||
                    ((l.includes('S召喚') || l.includes('X召喚') || l.includes('リンク召喚') || l.includes('P召喚') || l.includes('特殊召喚')) && !l.includes('効果') && !l.includes('effect') && !l.includes('コスト：') && !l.includes('Cost:'));
                return isSimpleMove;
            });

            if (isPureSummonOrPlaceWithoutEffect) {
                matchedCardId = null;
                foundInstanceId = null;
            } else if (snapshot.activeEffectCardId) {
                const recordedId = snapshot.activeEffectCardId;
                const recCard = snapshot.cards?.[recordedId] || get().cards[recordedId];
                const recCardId = recCard ? recCard.cardId : (recordedId.startsWith('c') ? recordedId : null);

                if (!matchedCardId && (newlyAddedLogs.some(l => l.includes('効果') || l.includes('effect') || l.includes('無効') || l.includes('negated')) || cutInToTrigger === 'ash' || cutInToTrigger === 'impermanence' || cutInToTrigger === 'impulse')) {
                    matchedCardId = recCardId;
                    if (recCard) foundInstanceId = recordedId;
                } else if (matchedCardId && recCard && recCard.cardId === matchedCardId) {
                    foundInstanceId = recordedId;
                }
            }

            // Look up the activating card instance & zone in prevSnapshot FIRST (pre-effect state!)
            // so the effect glow appears on the card right BEFORE its effect moves/processes!
            let preEffectInstanceId: string | null = foundInstanceId;
            let preEffectZone: any = null;
            const searchSnap = prevSnapshot || snapshot;
            const cardsDb = searchSnap.cards || snapshot.cards || get().cards;

            const matchesCardId = (id: string | null | undefined) => {
                if (!id || !matchedCardId) return false;
                const c = cardsDb?.[id] || snapshot.cards?.[id] || get().cards[id];
                return c?.cardId === matchedCardId;
            };

            if (matchedCardId) {
                // If we already have a specific instanceId, verify it exists in searchSnap
                if (preEffectInstanceId && !matchesCardId(preEffectInstanceId)) {
                    preEffectInstanceId = null;
                }

                // 1. Check if an instance of matchedCardId was moved as a cost/self-movement from prevSnapshot in this step:
                //    - Banished from GY (e.g. Necro Slime, Vice Typhon, Defense Soldier, DD Rebuild)
                //    - Moved from Hand to Monster/ST/GY (e.g. Gryphon, Scale Surveyor, Count Surveyor, Orthros, Zero Machinex, Clovis, Lance Soldier, Thomas, Kepler P-effect)
                //    - Moved from P-Zone / ST-Zone to Monster/GY/Hand (e.g. Zero Machinex, Defense Soldier, Orthros, Thomas, Apocalypse, Solomon, Caesar)
                //    - Moved from Extra Deck to Monster/P-Zone (e.g. Zero Machinex reaction, Ark Crisis, Bright Armageddon)
                //    - Moved from GY/Banished to Monster/ST/Hand (e.g. Vice Typhon, Clovis, Lance Soldier, Defense Soldier, Orthros, Thomas)
                if (!preEffectInstanceId && prevSnapshot) {
                    const movedActivator = moves.find(m => matchesCardId(m.cardId));
                    if (movedActivator) {
                        preEffectInstanceId = movedActivator.cardId;
                    }
                }

                // 2. Check if banished from GY in this step (even if not in moves array)
                if (!preEffectInstanceId && prevSnapshot?.graveyard && snapshot.banished) {
                    const prevGy = prevSnapshot.graveyard;
                    const banishedFromGyId = [...snapshot.banished].reverse().find((id: string) =>
                        prevGy.includes(id) && matchesCardId(id)
                    );
                    if (banishedFromGyId) {
                        preEffectInstanceId = banishedFromGyId;
                    }
                }

                // 3. If Impermanence / Harmonia / Monster effect on field, check EMZ & Monster Zones in searchSnap
                if (!preEffectInstanceId && searchSnap.extraMonsterZones) {
                    for (let idx = 0; idx < searchSnap.extraMonsterZones.length; idx++) {
                        const id = searchSnap.extraMonsterZones[idx];
                        if (matchesCardId(id)) {
                            preEffectInstanceId = id;
                            break;
                        }
                    }
                }
                if (!preEffectInstanceId && searchSnap.monsterZones) {
                    for (let idx = 0; idx < searchSnap.monsterZones.length; idx++) {
                        const id = searchSnap.monsterZones[idx];
                        if (matchesCardId(id)) {
                            preEffectInstanceId = id;
                            break;
                        }
                    }
                }

                // 4. Check Spell/Trap Zones & Field Zone in searchSnap
                if (!preEffectInstanceId && searchSnap.spellTrapZones) {
                    for (let idx = 0; idx < searchSnap.spellTrapZones.length; idx++) {
                        const id = searchSnap.spellTrapZones[idx];
                        if (matchesCardId(id)) {
                            preEffectInstanceId = id;
                            break;
                        }
                    }
                }
                if (!preEffectInstanceId && searchSnap.fieldZone && matchesCardId(searchSnap.fieldZone)) {
                    preEffectInstanceId = searchSnap.fieldZone;
                }

                // 5. Check Hand in searchSnap
                if (!preEffectInstanceId && searchSnap.hand) {
                    const inHandId = searchSnap.hand.find((id: string) => matchesCardId(id));
                    if (inHandId) preEffectInstanceId = inHandId;
                }

                // 6. Check Graveyard in searchSnap
                if (!preEffectInstanceId && searchSnap.graveyard) {
                    const inGraveId = [...searchSnap.graveyard].reverse().find((id: string) => matchesCardId(id));
                    if (inGraveId) preEffectInstanceId = inGraveId;
                }

                // 7. Check Banished in searchSnap
                if (!preEffectInstanceId && searchSnap.banished) {
                    const inBanishedId = [...searchSnap.banished].reverse().find((id: string) => matchesCardId(id));
                    if (inBanishedId) preEffectInstanceId = inBanishedId;
                }

                // 8. Check Extra Deck in searchSnap (e.g. Zero Machinex reaction c030, Ark Crisis c029, Bright Armageddon c035)
                if (!preEffectInstanceId && searchSnap.extraDeck) {
                    const inEdId = [...searchSnap.extraDeck].reverse().find((id: string) => matchesCardId(id));
                    if (inEdId) preEffectInstanceId = inEdId;
                }

                // 9. Fallback to snapshot if not found in prevSnapshot
                if (!preEffectInstanceId) {
                    const allSnapIds = [
                        ...(snapshot.monsterZones || []),
                        ...(snapshot.extraMonsterZones || []),
                        ...(snapshot.spellTrapZones || []),
                        snapshot.fieldZone,
                        ...(snapshot.hand || []),
                        ...(snapshot.graveyard || []),
                        ...(snapshot.banished || []),
                        ...(snapshot.extraDeck || [])
                    ].filter(Boolean) as string[];
                    const fallbackId = allSnapIds.find(id => matchesCardId(id));
                    if (fallbackId) preEffectInstanceId = fallbackId;
                }

                // Determine preEffectZone in searchSnap
                if (preEffectInstanceId) {
                    const mzIdx = searchSnap.monsterZones?.indexOf(preEffectInstanceId) ?? -1;
                    const emzIdx = searchSnap.extraMonsterZones?.indexOf(preEffectInstanceId) ?? -1;
                    const stzIdx = searchSnap.spellTrapZones?.indexOf(preEffectInstanceId) ?? -1;
                    if (mzIdx !== -1) preEffectZone = { type: 'MONSTER_ZONE', index: mzIdx };
                    else if (emzIdx !== -1) preEffectZone = { type: 'EXTRA_MONSTER_ZONE', index: emzIdx };
                    else if (stzIdx !== -1) preEffectZone = { type: 'SPELL_TRAP_ZONE', index: stzIdx };
                    else if (searchSnap.fieldZone === preEffectInstanceId) preEffectZone = { type: 'FIELD_ZONE', index: 0 };
                }
            }

            const isNegatedCutIn = cutInToTrigger === 'ash' || cutInToTrigger === 'impermanence' || cutInToTrigger === 'impulse';
            const isNegatedStepLog = newlyAddedLogs.some(l => (l.includes('無効') || l.includes('negated')) && !isZeusNegate(l));
            const initialEffectType: 'activation' | 'negated' | null = matchedCardId
                ? ((isNegatedStepLog && !isNegatedCutIn) ? 'negated' : 'activation')
                : null;

            // Detect if Xyz materials were detached in this step (present in prevSnapshot.materials[hostId] and absent in snapshot.materials[hostId] while host remains on field)
            const detachedMaterialIds = new Set<string>();
            if (prevSnapshot?.materials) {
                for (const [hostId, prevMats] of Object.entries(prevSnapshot.materials)) {
                    if (!Array.isArray(prevMats)) continue;
                    const currMats: string[] = Array.isArray(snapshot.materials?.[hostId]) ? snapshot.materials[hostId] : [];
                    const hostStillOnField =
                        (Array.isArray(snapshot.monsterZones) && snapshot.monsterZones.includes(hostId)) ||
                        (Array.isArray(snapshot.extraMonsterZones) && snapshot.extraMonsterZones.includes(hostId));
                    if (hostStillOnField) {
                        prevMats.forEach((matId: string) => {
                            if (!currMats.includes(matId)) {
                                detachedMaterialIds.add(matId);
                            }
                        });
                    }
                }
            }
            const hasXyzDetach = detachedMaterialIds.size > 0;

            let currentMidSnapshot = prevSnapshot ? JSON.parse(JSON.stringify(prevSnapshot)) : JSON.parse(JSON.stringify(snapshot));

            // Ensure P-scale cards that were already on the field are kept in P-zones
            // so they do not temporarily disappear, revert to hand, or animate.
            if (scaleIdsToKeep.size > 0 && currentMidSnapshot) {
                currentMidSnapshot = getMidSnapshot(currentMidSnapshot, snapshot, scaleIdsToKeep);
            }

            // Also keep standard pendulum summon safeguard for any scale card not covered above
            if (currentMidSnapshot && sCount > prevPendulumSummonCount && p1 && p4) {
                const scaleIds = new Set([p1, p4].filter(Boolean));
                currentMidSnapshot = getMidSnapshot(currentMidSnapshot, snapshot, scaleIds);
            }

            const prevStepLogs = prevSnapshot
                ? (Array.isArray(prevSnapshot.logs)
                    ? prevSnapshot.logs.filter((l: string) => !isSystemOrErrorLog(l))
                    : chronologicalLogs.slice(0, prevLogCount).reverse())
                : currentLogs;

            // Split moveGroups into:
            // 1. Xyz material detach cost groups (animate BEFORE the effect activation glow)
            // 2. Effect resolution / normal move groups (animate AFTER the effect activation glow)
            const detachCostGroups = hasXyzDetach
                ? moveGroups.filter(group => group.some(m => detachedMaterialIds.has(m.cardId)))
                : [];
            const effectMoveGroups = hasXyzDetach
                ? moveGroups.filter(group => !group.some(m => detachedMaterialIds.has(m.cardId)))
                : moveGroups;

            // --- PHASE 1: Xyz Material Detach Cost Animation (if any) ---
            if (detachCostGroups.length > 0 && currentAnimDuration > 30) {
                for (let g = 0; g < detachCostGroups.length; g++) {
                    if (!get().isReplaying) break;
                    const group = detachCostGroups[g];
                    set({ replayAnimations: group, replayAnimDuration: currentAnimDuration });

                    const movedIds = new Set(group.map(m => m.cardId));
                    currentMidSnapshot = getMidSnapshot(currentMidSnapshot || snapshot, snapshot, movedIds);

                    set({
                        ...currentMidSnapshot,
                        activeEffectCardId: null,
                        logs: prevStepLogs,
                        backgroundColor: currentBgColor,
                        fieldColor: currentFieldColor,
                        useGradient: currentUseGradient,
                        history: fullHistory,
                        isReplaying: true,
                        activeReplayCardId: null,
                        activeReplayInstanceId: null,
                        activeReplayZone: null,
                        activeReplayEffectType: null,
                    });

                    await waitReplay(currentAnimDuration);
                }
                set({ replayAnimations: null });
            }

            if (!get().isReplaying) break;

            // --- PHASE 2: Pre-Effect Activation Glow (Right BEFORE the card's effect is processed) ---
            if (matchedCardId && preEffectInstanceId) {
                const preEffectDuration = Math.max(300, Math.floor(550 / currentSpeed));
                set({
                    ...currentMidSnapshot,
                    activeEffectCardId: null,
                    logs: prevStepLogs,
                    backgroundColor: currentBgColor,
                    fieldColor: currentFieldColor,
                    useGradient: currentUseGradient,
                    history: fullHistory,
                    isReplaying: true,
                    replayAnimations: null,
                    activeReplayCardId: matchedCardId,
                    activeReplayInstanceId: preEffectInstanceId,
                    activeReplayZone: preEffectZone,
                    activeReplayEffectType: initialEffectType,
                });

                await waitReplay(preEffectDuration);
                if (!get().isReplaying) break;

                // If negated by Ash Blossom / Infinite Impermanence / Impulse, show the cut-in and red negated glow right here
                if (isNegatedCutIn && cutInToTrigger) {
                    if (cutInToTrigger === "ash") set({ showAshBlossomCutIn: true, activeReplayEffectType: 'negated', logs: currentLogs });
                    if (cutInToTrigger === "impermanence") set({ showInfiniteImpermanenceCutIn: true, activeReplayEffectType: 'negated', logs: currentLogs });
                    if (cutInToTrigger === "impulse") set({ showImpulseCutIn: true, activeReplayEffectType: 'negated', logs: currentLogs });

                    await waitReplay(1333);

                    if (cutInToTrigger === "ash") set({ showAshBlossomCutIn: false });
                    if (cutInToTrigger === "impermanence") set({ showInfiniteImpermanenceCutIn: false });
                    if (cutInToTrigger === "impulse") set({ showImpulseCutIn: false });
                    cutInToTrigger = null;
                    if (!get().isReplaying) break;
                }
            }

            // --- PHASE 3: Effect Resolution / Card Movement Animation ---
            if (effectMoveGroups.length > 0 && currentAnimDuration > 30) {
                console.log(`[Replay Step ${i}] Animating ${effectMoveGroups.length} move groups.`);
                for (let g = 0; g < effectMoveGroups.length; g++) {
                    if (!get().isReplaying) break;
                    const group = effectMoveGroups[g];

                    set({ replayAnimations: group, replayAnimDuration: currentAnimDuration });

                    const movedIds = new Set(group.map(m => m.cardId));
                    currentMidSnapshot = getMidSnapshot(currentMidSnapshot || snapshot, snapshot, movedIds);

                    set({
                        ...currentMidSnapshot,
                        activeEffectCardId: null,
                        logs: currentLogs,
                        backgroundColor: currentBgColor,
                        fieldColor: currentFieldColor,
                        useGradient: currentUseGradient,
                        history: fullHistory,
                        isReplaying: true,
                        activeReplayCardId: null,
                        activeReplayInstanceId: null,
                        activeReplayZone: null,
                        activeReplayEffectType: null,
                    });

                    await waitReplay(currentAnimDuration);
                }
            } else if (moves.length === 0) {
                console.log(`[Replay Step ${i}] No moves detected.`);
            }

            if (!get().isReplaying) break;

            // Apply final state of this step (clear pre-effect highlight so moved/target cards don't glow after resolution)
            set({
                ...snapshot,
                activeEffectCardId: null,
                logs: currentLogs,
                backgroundColor: currentBgColor,
                fieldColor: currentFieldColor,
                useGradient: currentUseGradient,
                history: fullHistory, // Preserve history array in state so it doesn't get lost
                searchState: { isOpen: false, filter: null, onSelect: null, prompt: undefined, source: undefined },
                effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
                targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
                zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null },
                modalQueue: [],
                pendingChain: [],
                isBatching: false,
                isReplaying: true,
                replayAnimations: null, // Clear animations exactly as the new state applies
                activeReplayCardId: null,
                activeReplayInstanceId: null,
                activeReplayZone: null,
                activeReplayEffectType: null,
            });

            // Trigger any remaining cut-in (e.g. Droll & Lock Bird after search resolves, or negation cut-in when no card was matched)
            if (cutInToTrigger) {
                await waitReplay(Math.min(200, currentPauseDuration));
                if (!get().isReplaying) break;

                if (cutInToTrigger === "ash") set({ showAshBlossomCutIn: true });
                if (cutInToTrigger === "impermanence") set({ showInfiniteImpermanenceCutIn: true });
                if (cutInToTrigger === "impulse") set({ showImpulseCutIn: true });
                if (cutInToTrigger === "droll") set({ showDrollCutIn: true });

                await waitReplay(1333);

                if (cutInToTrigger === "ash") set({ showAshBlossomCutIn: false });
                if (cutInToTrigger === "impermanence") set({ showInfiniteImpermanenceCutIn: false });
                if (cutInToTrigger === "impulse") set({ showImpulseCutIn: false });
                if (cutInToTrigger === "droll") set({ showDrollCutIn: false });
                if (!get().isReplaying) break;
            }

            prevSnapshot = snapshot;

            await waitReplay(currentPauseDuration);
        }

        const completedNormally = get().isReplaying;
        if (completedNormally) {
            // Restore final state logs fully so another replay or regular play can continue
            set({
                isReplaying: false,
                activeEffectCardId: null,
                showPendulumCutIn: false,
                showAshBlossomCutIn: false,
                showInfiniteImpermanenceCutIn: false,
                showImpulseCutIn: false,
                showDrollCutIn: false,
                showNibiruCutIn: false,
                showHarmoniaCutIn: false,
                logs: originalLogs,
                history: fullHistory,
                replayAnimations: null,
                activeReplayCardId: null,
                activeReplayInstanceId: null,
                activeReplayZone: null,
                activeReplayEffectType: null,
                replayOriginalLogs: null,
                currentStepIndex: fullHistory.length - 1
            });
        } else {
            // Stopped mid-replay: keep the current step's board and logs so the user can resume ("ここから再生") or continue playing from here
            const stoppedStep = Math.max(0, Math.min(get().currentStepIndex, fullHistory.length - 1));
            const stoppedSnap = fullHistory[stoppedStep] || fullHistory[fullHistory.length - 1];
            const stoppedLogCount = getStepLogCount(stoppedSnap);
            const stoppedLogs = Array.isArray(stoppedSnap?.logs)
                ? stoppedSnap.logs.filter((l: string) => !isSystemOrErrorLog(l))
                : chronologicalLogs.slice(0, stoppedLogCount).reverse();
            set({
                ...(stoppedSnap || {}),
                backgroundColor: currentBgColor,
                fieldColor: currentFieldColor,
                useGradient: currentUseGradient,
                isReplaying: false,
                activeEffectCardId: null,
                showPendulumCutIn: false,
                showAshBlossomCutIn: false,
                showInfiniteImpermanenceCutIn: false,
                showImpulseCutIn: false,
                showDrollCutIn: false,
                showNibiruCutIn: false,
                showHarmoniaCutIn: false,
                logs: stoppedLogs,
                history: fullHistory.slice(0, stoppedStep),
                historySource: fullHistory,
                replayOriginalLogs: originalLogs,
                replayAnimations: null,
                activeReplayCardId: null,
                activeReplayInstanceId: null,
                activeReplayZone: null,
                activeReplayEffectType: null,
                currentStepIndex: stoppedStep
            });
        }
    },

    // ... existing actions ...

    resolveTrigger: (cardId) => {
        const store = get();
        if (store.triggerCandidates.includes(cardId)) {
            // Save pre-trigger state for Undo and set activeEffectCardId for Replay
            get().pushHistory();
            useGameStore.setState({ activeEffectCardId: cardId });

            // Only remove the current card from candidates
            useGameStore.setState(prev => ({ triggerCandidates: prev.triggerCandidates.filter(id => id !== cardId) }));
            const cardDef = store.cards[cardId];
            if (cardDef && EFFECT_LOGIC[cardDef.cardId]) {
                const isAbyssInPZone = cardDef.cardId === 'c008' && [0, 4].some(idx => get().spellTrapZones[idx] === cardId);
                if (cardDef.cardId !== 'c007' && cardDef.cardId !== 'c019' && cardDef.cardId !== 'c041' && cardDef.cardId !== 'c011' && !isAbyssInPZone) {
                    store.addLog(formatLog('log_trigger_activated', { card: getCardName(cardDef, store.language) }));
                }
                // Execute logic as 'TRIGGER'
                try {
                    EFFECT_LOGIC[cardDef.cardId](get(), cardId, 'TRIGGER');
                } finally {
                    // Finalize highlight if no async/UI logic was triggered
                    if (!get().effectSelectionState.isOpen && !get().targetingState.isOpen && !get().searchState.isOpen && !get().zoneSelectionState.isOpen) {
                        get().pushHistory();
                        set({ activeEffectCardId: null });
                    }
                }
            }
        }
    },

    loadArchive: (archive: any) => {
        let rawHistory = archive.history;

        // 解凍処理: compressedHistory が存在し、かつ history が空または無効な場合に解凍を行う
        if (isCompressedHistory(archive.compressedHistory)) {
            rawHistory = decompressHistory(archive.compressedHistory);
        }

        if (!rawHistory || !Array.isArray(rawHistory) || rawHistory.length === 0) return;

        const allLogs: string[] = archive.logs || rawHistory[rawHistory.length - 1]?.logs || [];
        const chronologicalLogs = [...allLogs].reverse();
        const isTellBurnLog = (l: string) => l.includes('1000バーン（DDD狙撃王テル効果');
        const isSelfDamageLog = (l: string) => l.includes('1000ダメージ') || l.includes('ダメージを受ける');
        const totalBurns = allLogs.filter(isTellBurnLog).length;
        const routeFtkActive = Boolean(rawHistory[rawHistory.length - 1]?.ftkModeActive || totalBurns >= 8 || get().ftkModeActive);

        const history = rawHistory.map((snap: Partial<GameState>) => {
            const stepLogs = Array.isArray(snap.logs)
                ? snap.logs
                : chronologicalLogs.slice(0, snap.logCount ?? 0);
            const burnCount = stepLogs.filter(isTellBurnLog).length;
            const hasSelfDamage = stepLogs.some(isSelfDamageLog) || (typeof snap.lp === 'number' && snap.lp < 8000);
            const computedLp = Math.max(0, 8000 - burnCount * 1000);
            const snapLp = (typeof snap.opponentLp === 'number' && snap.opponentLp < 8000)
                ? Math.min(snap.opponentLp, computedLp)
                : computedLp;
            const ftkActive = snap.ftkModeActive ?? routeFtkActive;

            return {
                ...snap,
                isTellBuffActive: snap.isTellBuffActive !== undefined ? (snap.isTellBuffActive || hasSelfDamage) : hasSelfDamage,
                ftkModeActive: ftkActive,
                opponentLp: snapLp,
                ftkVictory: Boolean(ftkActive && snapLp === 0),
            };
        });

        // Reset to final state of the replay per user request
        const initialState = history[history.length - 1];
        const enrichedCards: { [id: string]: Card } = {};
        const rawCards = initialState.cards || get().cards || {};
        Object.entries(rawCards).forEach(([id, card]: [string, any]) => {
            if (!card) return;
            const dbDef = (card.cardId && CARD_DATABASE[card.cardId]) ? CARD_DATABASE[card.cardId] : null;
            enrichedCards[id] = {
                ...(dbDef || {}),
                ...card,
                imageUrl: card.imageUrl || dbDef?.imageUrl,
                name: card.name || dbDef?.name || '',
                nameJa: card.nameJa || dbDef?.nameJa || '',
                description: card.description || dbDef?.description || '',
                descriptionJa: card.descriptionJa || dbDef?.descriptionJa || '',
            };
        });

        set({
            ...initialState,
            cards: enrichedCards,
            history: history,
            historySource: history,
            jumpHistory: [],
            // Ensure derived state / UI is clean
            isReplaying: false,
            currentStepIndex: history.length - 1,
            logs: allLogs,
            replayAnimations: null,
            activeReplayCardId: null,
            activeReplayInstanceId: null,
            activeReplayZone: null,
            activeReplayEffectType: null,
            replayOriginalLogs: null,
            showPendulumCutIn: false,
            showAshBlossomCutIn: false,
            showInfiniteImpermanenceCutIn: false,
            showImpulseCutIn: false,
            showDrollCutIn: false,
            showNibiruCutIn: false,
            showHarmoniaCutIn: false,

            // Clean UI
            searchState: { isOpen: false, filter: null, onSelect: null, prompt: undefined, source: undefined },
            effectSelectionState: { isOpen: false, title: '', options: [], onSelect: null },
            targetingState: { isOpen: false, filter: null, onSelect: null, mode: 'normal' },
            zoneSelectionState: { isOpen: false, title: '', filter: null, onSelect: null },
            modalQueue: [],
            pendingChain: [],
            isBatching: false,
            activeEffectCardId: null,
            lastEffectSourceId: null
        });
    }
}));

if (typeof window !== 'undefined') {
    (window as any).useGameStore = useGameStore;
}


