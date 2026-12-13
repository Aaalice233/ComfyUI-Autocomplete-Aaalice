import { jest } from '@jest/globals';
import {
    AUTOCOMPLETE_TAG_INSERTED_EVENT,
    AutocompleteEventHandler,
    __test__
} from "../../web/js/autocomplete.js";
import {
    TagData,
    TagSource,
    ModelTagSource,
    autoCompleteData
} from "../../web/js/data.js";
import {
    createFlexSearchDocument,
    createFlexSearchDocumentForModel
} from "../../web/js/searchengine.js"
import { settingValues } from "../../web/js/settings.js";

const {
    searchCompletionCandidates,
    sequentialSearch,
    searchWithFlexSearch,
    shouldUseFastSearch,
    getSearchCandidateLimit,
    preserveSelectedCandidateIndex,
    shouldRefreshCandidatePopupLayout,
    matchWord,
    getCurrentPartialTag,
    insertTagToTextArea
} = __test__;


// Helper function to create mock textarea element
function createMockTextarea(value, selectionStart, selectionEnd = -1, attributes = {}) {
    return {
        value: value,
        selectionStart: selectionStart,
        selectionEnd: selectionEnd > selectionStart ? selectionEnd : selectionStart,
        nodeName: 'TEXTAREA',
        focus() { document.setFocus(this); },
        setSelectionRange: () => { },
        getBoundingClientRect: () => ({
            top: 0,
            left: 0,
            width: 300,
            height: 100
        }),
        scrollTop: 0,
        scrollLeft: 0,
        ownerDocument: {
            defaultView: typeof window !== 'undefined' ? window : {},
            documentElement: typeof document !== 'undefined' ? document.documentElement : {}
        },
        dispatchEvent: () => { },
        getAttribute: name => attributes[name] ?? null
    };
}

// Test data setup function
function setupTestData() {
    // Clear existing data
    Object.keys(autoCompleteData).forEach(key => delete autoCompleteData[key]);

    // Create mock AutocompleteData structure for each source
    const sources = [...Object.values(TagSource), ...Object.values(ModelTagSource)];

    sources.forEach(source => {
        autoCompleteData[source] = {
            flexSearchDocument: null,
            sortedTags: [],
            tagMap: new Map(),
            aliasMap: new Map(),
            cooccurrenceMap: new Map(),
            isInitializing: false,
            initialized: true,
            baseLoadingProgress: {
                cooccurrence: 0
            }
        };
    });

    // Add sample tag data for testing
    const sampleTags = [
        new TagData('1girl', 0, 1000000, ['one_girl'], TagSource.Danbooru),
        new TagData('blue_hair', 0, 500000, ['blue hair'], TagSource.Danbooru),
        new TagData('long_hair', 0, 800000, [], TagSource.Danbooru),
        new TagData('__wildcard__', 0, 100, [], TagSource.Danbooru),
        new TagData(':d', 0, 50000, [], TagSource.Danbooru),
        new TagData(':3', 0, 30000, [], TagSource.Danbooru),
        new TagData(':p', 0, 20000, [], TagSource.Danbooru),
        new TagData(':>', 0, 10000, [], TagSource.Danbooru),
        new TagData('>:<', 0, 9000, [], TagSource.Danbooru),
        new TagData('test_tag', 0, 1000, ['test'], TagSource.E621),
        new TagData('<lora:test_model>', 0, 0, [], ModelTagSource.Lora),
        new TagData('embedding:test_embedding', 0, 0, [], ModelTagSource.Embeddings)
    ];

    // Distribute tags across sources
    sampleTags.forEach(tagData => {
        const source = tagData.source;
        autoCompleteData[source].sortedTags.push(tagData);
        autoCompleteData[source].tagMap.set(tagData.tag, tagData);

        // Add aliases to alias map
        if (tagData.alias && Array.isArray(tagData.alias)) {
            tagData.alias.forEach(alias => {
                autoCompleteData[source].aliasMap.set(alias, tagData.tag);
            });
        }
    });

    // Sort tags and build flexsearch index
    sources.forEach(source => {
        autoCompleteData[source].sortedTags.sort((a, b) => b.count - a.count);

        const isModelSrc = Object.values(ModelTagSource).includes(source);
        const doc = isModelSrc ? createFlexSearchDocumentForModel() : createFlexSearchDocument();
        autoCompleteData[source].sortedTags.forEach((tagData, i) => {
            doc.add(i, tagData);
        });

        autoCompleteData[source].flexSearchDocument = doc;
    });
}

describe('Autocomplete Functions', () => {
    beforeEach(() => {
        setupTestData();

        // Mock global document
        global.document = {
            execCommand: (commandId, showUI, value) => {
                switch (commandId) {
                    case "insertText":
                        if (document.focusedElement) {
                            document.focusedElement.value += value;
                        }
                        break;
                    default:
                        throw new Error('Not implemented!');
                }
            },
            createElement: () => ({
                id: '',
                style: {},
                innerHTML: '',
                appendChild: () => { },
                getBoundingClientRect: () => ({
                    top: 0,
                    left: 0,
                    width: 300,
                    height: 100
                })
            }),
            setFocus: (element) => {
                document.focusedElement = element;
            },
            body: {
                appendChild: () => { },
                removeChild: () => { }
            },
            focusedElement: null
        };

        // Mock global window
        global.window = {
            getComputedStyle: () => ({
                lineHeight: '20px',
                fontSize: '14px',
                fontFamily: 'Arial'
            })
        };
    });

    test('automatically avoids sequential scans for a large tag source', () => {
        settingValues.useFastSearch = false;
        autoCompleteData[TagSource.Danbooru].sortedTags.length = 50_000;
        expect(shouldUseFastSearch()).toBe(true);
        settingValues.useFastSearch = true;
    });

    test('falls back safely while a source is still loading', () => {
        settingValues.useFastSearch = false;
        const sourceData = autoCompleteData[TagSource.Danbooru];
        sourceData.flexSearchDocument = null;
        sourceData.sortedTags = [new TagData('1girl', 0, 100, [], TagSource.Danbooru)];
        sourceData.tagMap = new Map([['1girl', sourceData.sortedTags[0]]]);

        expect(() => searchWithFlexSearch('1', new Set(['1']), 10)).not.toThrow();
        expect(shouldUseFastSearch()).toBe(false);
        settingValues.useFastSearch = true;
    });

    test('skips a source that has not been created yet', () => {
        delete autoCompleteData[TagSource.Danbooru];
        expect(() => searchWithFlexSearch('1', new Set(['1']), 10)).not.toThrow();
    });

    test('bounds the ranked candidate pool to limit per-keystroke work', () => {
        settingValues.maxSuggestions = 25;
        expect(getSearchCandidateLimit()).toBe(100);
        expect(getSearchCandidateLimit(45)).toBe(180);
    });

    test('coalesces rapid keystrokes before running indexed search', async () => {
        const firstTarget = { value: 'gi' };
        const latestTarget = { value: 'gir' };
        const handler = {
            _debounceTimer: null,
            autocompleteUI: { updateDisplay: target => calls.push(target) },
        };
        const calls = [];
        settingValues.useFastSearch = true;

        AutocompleteEventHandler.prototype._triggerUpdateDisplay.call(handler, firstTarget);
        AutocompleteEventHandler.prototype._triggerUpdateDisplay.call(handler, latestTarget);
        expect(calls).toHaveLength(0);

        await new Promise(resolve => setTimeout(resolve, 25));
        expect(calls).toEqual([latestTarget]);
    });

    test('hides instead of searching when the input is clicked', () => {
        const hide = jest.fn();
        const updateDisplay = jest.fn();
        const handler = {
            hide,
            autocompleteUI: { updateDisplay },
        };

        expect(AutocompleteEventHandler.prototype.handleClick.call(handler)).toBe(false);
        expect(hide).toHaveBeenCalledTimes(1);
        expect(updateDisplay).not.toHaveBeenCalled();
    });

    describe('matchWord', () => {

        test('should match exact queries', () => {
            const queries = new Set(['1girl', '1girls']);
            const result = matchWord('1girl', queries);

            expect(result.matched).toBe(true);
            expect(result.isExactMatch).toBe(true);
        });

        test('should match partial queries', () => {
            const queries = new Set(['girl']);
            const result = matchWord('1girl', queries);

            expect(result.matched).toBe(true);
            expect(result.isExactMatch).toBe(false);
        });

        test('should handle wildcard prefixes', () => {
            const queries = new Set(['__wild']);
            const result = matchWord('__wildcard__', queries);

            expect(result.matched).toBe(true);
            expect(result.isExactMatch).toBe(false);
        });

        test('should handle symbol-only queries', () => {
            const queries = new Set([':d']);
            const result = matchWord(':d', queries);

            expect(result.matched).toBe(true);
            expect(result.isExactMatch).toBe(true);
        });

        test('should match after removing common symbols', () => {
            const queries = new Set(['blue hair']);
            const result = matchWord('blue_hair', queries);

            expect(result.matched).toBe(true);
            expect(result.isExactMatch).toBe(false);
        });

        test('should not match unrelated queries', () => {
            const queries = new Set(['test']);
            const result = matchWord('1girl', queries);

            expect(result.matched).toBe(false);
            expect(result.isExactMatch).toBe(false);
        });

    });

    describe('getCurrentPartialTag', () => {

        test('should extract partial tag before cursor', () => {
            const textarea = createMockTextarea('1girl, blue_hair', 14);
            const result = getCurrentPartialTag(textarea);

            expect(typeof result).toBe('string');
            expect(result).toBe('blue_ha');
        });

        test('should return full tag when cursor is at the end', () => {
            const textarea = createMockTextarea('1girl', 5);
            const result = getCurrentPartialTag(textarea);

            expect(typeof result).toBe('string');
            expect(result).toBe('1girl');
        });

        test('should handle empty textarea', () => {
            const textarea = createMockTextarea('', 0);
            const result = getCurrentPartialTag(textarea);

            expect(typeof result).toBe('string');
            expect(result).toBe('');
        });

        test('should handle newline separators', () => {
            const textarea = createMockTextarea('1girl\nblue_h', 12);
            const result = getCurrentPartialTag(textarea);

            expect(typeof result).toBe('string');
            expect(result).toBe('blue_h');
        });

    });

    describe('searchCompletionCandidates', () => {
        test('should return an empty array for empty input', () => {
            const textarea = createMockTextarea('', 0);
            const results = searchCompletionCandidates(textarea);

            expect(Array.isArray(results)).toBe(true);
            expect(results.length).toBe(0);
        });

        test('should return an empty array for null input', () => {
            const results = searchCompletionCandidates(null);
            expect(Array.isArray(results)).toBe(true);
            expect(results.length).toBe(0);
        });

        test('should return an empty array for undefined input', () => {
            const results = searchCompletionCandidates(undefined);
            expect(Array.isArray(results)).toBe(true);
            expect(results.length).toBe(0);
        });

        test('should return multiple candidates for valid input', () => {
            const textarea = createMockTextarea('test', 4);
            const results = searchCompletionCandidates(textarea);

            expect(Array.isArray(results)).toBe(true);
            expect(results.map(tagData => tagData.tag))
                .toEqual(expect.arrayContaining([
                    'test_tag', '<lora:test_model>', 'embedding:test_embedding'
                ]));
        });

        test('should find wildcard tag', () => {
            const textarea = createMockTextarea('__wild', 6);
            const results = searchCompletionCandidates(textarea);

            expect(Array.isArray(results)).toBe(true);
            expect(results.map(tagData => tagData.tag))
                .toEqual(expect.arrayContaining(['__wildcard__']));
        });

        test.each([sequentialSearch, searchWithFlexSearch])('%p finds colon-prefixed faces without matching model names', search => {
            const results = search(':', new Set([':'])).map(candidate => candidate.tag);
            expect(results).toEqual(expect.arrayContaining([':d', ':3', ':p', ':>', '>:<']));
            expect(results).not.toContain('embedding:test_embedding');
            expect(results).not.toContain('<lora:test_model>');
        });

        test.each([':3', '1girl, :3', '1girl\n:3', '(:3'])('completes the numeric face in %s', value => {
            const input = createMockTextarea(value, value.length);
            expect(searchCompletionCandidates(input)[0]?.tag).toBe(':3');
        });

        test.each(['blue_hair:3', '(blue_hair:1.2)', 'tag:-0.5', 'tag:.5', 'tag:1.', ':3:1.2', '<lora:test_model:0.8>'])(
            'does not suggest tags inside a weight in %s', value => {
                expect(getCurrentPartialTag(createMockTextarea(value, value.length))).toBe('');
            },
        );

        test('should find emoticon tag', () => {
            const textarea = createMockTextarea(':d', 2);
            const results = searchCompletionCandidates(textarea);

            expect(Array.isArray(results)).toBe(true);
            expect(results.map(tagData => tagData.tag))
                .toEqual(expect.arrayContaining([':d']));
        });
    });

    describe('sequentialSearch', () => {

        test('should find and return matching tags', () => {
            const partialTag = 'test';
            const queryVariations = new Set([partialTag.toLowerCase()]);

            const results = sequentialSearch(partialTag, queryVariations);

            expect(Array.isArray(results)).toBe(true);
            expect(results.map(tagData => tagData.tag))
                .toEqual(expect.arrayContaining([
                    'test_tag', '<lora:test_model>', 'embedding:test_embedding'
                ]));
        });

    });

    describe('searchWithFlexSearch', () => {

        test('should find and return matching tags using FlexSearch', () => {
            const partialTag = 'test';
            const queryVariations = new Set([partialTag.toLowerCase()]);

            const results = searchWithFlexSearch(partialTag, queryVariations);

            expect(Array.isArray(results)).toBe(true);
            expect(results.map(tagData => tagData.tag))
                .toEqual(expect.arrayContaining([
                    'test_tag', '<lora:test_model>', 'embedding:test_embedding'
                ]));
        });

        test('filters a stale CSV alias after online translation replaces it', () => {
            const candidate = new TagData('translated_tag', 0, 100, ['旧译名'], TagSource.Danbooru);
            const sourceData = autoCompleteData[TagSource.Danbooru];
            const index = sourceData.sortedTags.length;
            sourceData.sortedTags.push(candidate);
            sourceData.tagMap.set(candidate.tag, candidate);
            sourceData.flexSearchDocument.add(index, candidate);

            candidate.alias = ['新译名'];
            const results = searchWithFlexSearch('旧译名', new Set(['旧译名']));

            expect(results.map(item => item.tag)).not.toContain('translated_tag');
        });

    });

    test('preserves the selected tag identity after asynchronous candidates reorder', () => {
        const candidates = [
            new TagData('new_exact', 0, 1000, [], TagSource.Danbooru),
            new TagData('selected_tag', 0, 10, [], TagSource.Danbooru),
        ];
        expect(preserveSelectedCandidateIndex(
            candidates,
            `${TagSource.Danbooru}\0selected_tag`,
            0,
        )).toBe(1);
    });

    test('refreshes popup layout when asynchronous providers change the candidate count', () => {
        expect(shouldRefreshCandidatePopupLayout(3, 40, true)).toBe(true);
        expect(shouldRefreshCandidatePopupLayout(40, 40, true)).toBe(false);
        expect(shouldRefreshCandidatePopupLayout(40, 40, false)).toBe(true);
    });

    describe('insertTagToTextArea', () => {

        test('should insert tag and replace underscore with space', () => {
            const textarea = createMockTextarea('1girl, ', 7);
            const tagData = { tag: 'blue_hair', source: 'danbooru' };

            expect(() => {
                insertTagToTextArea(textarea, tagData);
            }).not.toThrow();

            expect(textarea.value).toBe('1girl, blue hair, ');
        });

        test('should preserve raw booru character tags for tag-query inputs', () => {
            const input = createMockTextarea('fri', 3, -1, {
                'data-autocomplete-plus-mode': 'raw-tag'
            });
            const tagData = {
                tag: 'frieren_(sousou_no_frieren)',
                source: 'danbooru',
                categoryText: 'character'
            };

            insertTagToTextArea(input, tagData);

            expect(input.value).toBe('frieren_(sousou_no_frieren)');
        });

        test('should complete model tag and add trailing comma', () => {
            const textarea = createMockTextarea('<lora:', 6);
            const tagData = { tag: '<lora:my_model>', source: 'lora' };

            expect(() => {
                insertTagToTextArea(textarea, tagData);
            }).not.toThrow();

            expect(textarea.value).toBe('<lora:my_model:1.0>, ');
        });

        test('should complete embedding tag without adding weight', () => {
            const textarea = createMockTextarea('embedding:', 10);
            const tagData = { tag: 'embedding:my_embedding', source: 'embeddings' };

            expect(() => {
                insertTagToTextArea(textarea, tagData);
            }).not.toThrow();

            expect(textarea.value).toBe('embedding:my_embedding, ');
        });

        test('should handle wildcard tag insertion', () => {
            const textarea = createMockTextarea('__wild', 6);
            const tagData = { tag: '__wildcard__', source: 'danbooru' };

            insertTagToTextArea(textarea, tagData);

            expect(textarea.value).toBe('__wildcard__, ');
        });

        test('should handle emoticon tag insertion', () => {
            const textarea = createMockTextarea(':d', 2);
            const tagData = { tag: ':d', source: 'danbooru' };

            insertTagToTextArea(textarea, tagData);

            expect(textarea.value).toBe(':d, ');
        });

        test('should notify handlers after autocomplete insertion finishes', async () => {
            const textarea = createMockTextarea('1g', 2);
            const dispatchedEventTypes = [];
            textarea.dispatchEvent = event => dispatchedEventTypes.push(event.type);

            insertTagToTextArea(textarea, { tag: '1girl', source: 'danbooru' });

            expect(dispatchedEventTypes).not.toContain(AUTOCOMPLETE_TAG_INSERTED_EVENT);
            await Promise.resolve();
            expect(dispatchedEventTypes).toContain(AUTOCOMPLETE_TAG_INSERTED_EVENT);
        });

    });
});
