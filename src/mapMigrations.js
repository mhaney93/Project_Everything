// Structural map migrations run on every load, so each one must be
// idempotent: a map that is already migrated comes back unchanged.

// Each entry keeps exactly one built-in node with `label`, under the node at
// `homePath` (a chain of labels ending at the new parent). Every other
// built-in copy is merged into it: matching children merge recursively,
// anything the home copy lacks (custom nodes, deeper subtrees) is moved
// across, notes and summaries are carried over (a summary that differs from
// the home copy's becomes a note), and the copy itself is removed.
// When only the start of `homePath` is stored, the missing levels are created
// from the built-in taxonomy first, so a copy is never left behind for the
// stale-child prune to delete.
// With `dropBareCopies`, copies outside the home that hold nothing the owner
// wrote (no custom node, note or stored summary in their subtree) are deleted
// outright instead.
//
// Entries with a path (a chain of labels ending at the built-in node itself)
// change one place in the tree instead:
// - `rename` relabels the node to `label` (possibly its own label), dropping a stored summary only when
//   it is one of `dropSummaries`, so the built-in summary of the new label shows.
// - `add` creates a built-in child `add` under the node at `under`, when that
//   node's built-in children are already stored (expanding never adds more).
//   With `everyCopy`, it also does so under a copy with nothing stored under
//   it yet, built-in or custom (one whose label the owner saved in the
//   editor, which never offers its built-in children otherwise); a copy
//   holding only custom children is left alone. Give such a node an entry for
//   each of its built-in children, so the first one stored does not stand in
//   for the rest.
//   An `add` the taxonomy no longer lists under that parent is skipped.
// - `regroup` moves the named children `labels` of every non-Personal copy of
//   the node at the path into its new child `into`; see regroupBuiltInChildren.
// - `reorder` puts the stored built-in children of every non-Personal copy of
//   the node at the path into the order of `labels`; see reorderBuiltInChildren.
// - `move` reparents the node, with its subtree, under the node at `into`,
//   creating `into` when only its parent is stored. With `id`, it moves the
//   node with that id at the path instead, custom or not.
// - `remove` merges the node into its namesake under `mergeInto` (notes,
//   children carry over, a differing summary becomes a note). With `as`, it
//   merges into the node labelled `as` there instead, creating the missing
//   levels of that path from the built-in taxonomy, and `summary` stands in
//   for the removed node's retired built-in summary. Without a target, a node holding anything
//   the owner wrote becomes custom and stays put; a bare one is deleted (a
//   stored copy of `summary` on the node itself does not count as the owner's).
//   With `exclude`, the label also goes into the parent's excludedChildLabels,
//   for a parent label whose built-in children other copies of it still need.
// A node that lands beside a namesake is merged into it the same way.
//
// `rehomeOrphans` reattaches nodes whose parent no longer exists (left behind
// when an older app version dropped a stale built-in node but not its
// children); see rehomeOrphans below.
const PERSONALITY_ARCHETYPES = ['Personality Psychology', 'Archetypes']
const MARK_PEARSON = [...PERSONALITY_ARCHETYPES, 'Mark & Pearson\'s 12 Archetypes']
const MARK_PEARSON_FIGURES = [...MARK_PEARSON, 'Universal Archetypal Figures/Patterns']
const ARCHETYPE_COMBINATIONS = [...PERSONALITY_ARCHETYPES, 'My Archetype Combinations']
const JUNG_ANALYTICAL_PSYCHOLOGY = ['Depth Psychology', 'Jung\'s Analytical Psychology']
const JUNG_ARCHETYPAL_FIGURES = ['Collective Unconscious', 'Jungian Archetypes', 'Situational Archetypes/Motifs', 'Archetypal Figures']
const UNIVERSAL_FIGURES_SUMMARY = 'The recurring character types and narrative patterns that appear universally across myth, religion, and storytelling as expressions of the collective unconscious.'
const WISE_OLD_MAN_SUMMARY = 'An archetype representing wisdom, guidance, and spiritual insight, often appearing as a mentor or advisor figure.'
const TRICKSTER_SUMMARY = 'An archetype embodying chaos, disruption, and the challenging of norms, often bringing about change through unconventional or subversive means.'
const JUNGIAN_HERO_SUMMARY = 'An archetype representing the ego\'s journey of overcoming obstacles, achieving individuation, and integrating the Self.'
const JUNGIAN_ARCHETYPES_SUMMARY = 'Universal, inherited patterns of thought and imagery residing in the collective unconscious, influencing human behavior and cultural expressions as described by Carl Jung.'
const PANAS_RESULTS = ['Positive And Negative Affect Schedule (PANAS)', 'Results|PANAS']
const RWANDAN_GENOCIDE = 'Rwandan Genocide (1994)'
const FINE_ARTS = ['Arts', 'Visual Arts', 'Fine Arts']
const MEDIA_ARTS = ['Arts', 'Media Arts']
const ISAIAH_ORACLES = ['Isaiah', '1–35 (Judgment and Promise)', '13:1–23:18 (Oracles Against the Nations)']
const GALILEAN_MINISTRY = ['Matthew', '4:12–9:35 (The Galilean Ministry Begins)']
const PETERS_DENIALS_SUMMARY = 'Peter follows into the high priest\'s courtyard and denies Jesus twice at the gate; meanwhile Jesus is questioned about his teaching and struck by a guard.'
const FINE_ARTS_SUMMARY = 'The visual and performing arts created primarily for aesthetic and expressive purposes, including film, painting, and sculpture.'
const KECCAK256_SUMMARY = 'Computes the Keccak-256 hash (a bytes32) of a bytes input, often built with abi.encode or abi.encodePacked, e.g. keccak256(abi.encodePacked("x")).'
const HISTORY_OF_PHILOSOPHY = ['History of Philosophy']
const VEDIC = [...HISTORY_OF_PHILOSOPHY, 'Vedic Indian Philosophy (16th c BC - 6th c BC)']
const CLASSICAL_CHINESE = [...HISTORY_OF_PHILOSOPHY, 'Classical Chinese Philosophy (6th c BC - 3rd c BC)']
const DAOISM = [...CLASSICAL_CHINESE, 'Daoism (6th c BC - present)']
const CONFUCIANISM = [...CLASSICAL_CHINESE, 'Confucianism (551 BC - present)']
const MOHISM = [...CLASSICAL_CHINESE, 'Mohism (5th c BC - 3rd c BC)']
const SCHOOL_OF_NAMES = [...CLASSICAL_CHINESE, 'School of Names (4th c BC - 3rd c BC)']
const LEGALISM = [...CLASSICAL_CHINESE, 'Legalism (4th c BC - 3rd c BC)']
const EARLY_AFRICANA = [...HISTORY_OF_PHILOSOPHY, 'Early Africana Philosophy (c. 24th c BC - 19th c)']
const ANCIENT_GREEK = [...HISTORY_OF_PHILOSOPHY, 'Ancient Western Philosophy (6th c BC - 5th c AD)', 'Ancient Greek Philosophy (6th c BC - 1st c BC)']
const CLASSICAL_GREEK = [...ANCIENT_GREEK, 'Classical Greek Philosophy (5th c BC - 4th c BC)']
const HELLENISTIC = [...ANCIENT_GREEK, 'Hellenistic Philosophy (3rd c BC - 1st c BC)']
const LATE_NEOPLATONISM = [...HISTORY_OF_PHILOSOPHY, 'Ancient Western Philosophy (6th c BC - 5th c AD)', 'Late Antiquity (1st c AD - 6th c AD)', 'Late Neoplatonism (350 AD - 500 AD)']
const CLASSICAL_INDIAN = [...HISTORY_OF_PHILOSOPHY, 'Classical Indian Philosophy (6th c BC - 11th c AD)']
const INDIAN_BUDDHISM = [...CLASSICAL_INDIAN, 'Indian Buddhism (6th c BC - present)']
const IMPERIAL_CHINESE = [...HISTORY_OF_PHILOSOPHY, 'Imperial Chinese Philosophy (3rd c BC - 20th c AD)']
const MEDIEVAL_WESTERN = [...HISTORY_OF_PHILOSOPHY, 'Medieval Western Philosophy (5th c - 15th c)']
const SCHOLASTICISM = [...MEDIEVAL_WESTERN, 'Scholasticism (11th c - 17th c)']
const MEDIEVAL_INDIAN = [...HISTORY_OF_PHILOSOPHY, 'Medieval Indian Philosophy (8th c - 18th c)']
const EARLY_MODERN = [...HISTORY_OF_PHILOSOPHY, 'Early Modern Western Philosophy (17th c - 18th c)']
const LATE_MODERN = [...HISTORY_OF_PHILOSOPHY, 'Late Modern Western Philosophy (19th c)']
const CONTEMPORARY_WESTERN = [...HISTORY_OF_PHILOSOPHY, 'Contemporary Western Philosophy (19th c - 21st c)']
const ANALYTIC = [...CONTEMPORARY_WESTERN, 'Analytic Philosophy (1900s - present)']
const CONTINENTAL = [...CONTEMPORARY_WESTERN, 'Continental Philosophy (1920s - present)']
const PRE_SOCRATIC = [...ANCIENT_GREEK, 'Pre-Socratic Philosophy (6th c BC - 5th c BC)']
const GOLDEN_AGE_ISLAMIC = [...HISTORY_OF_PHILOSOPHY, 'Golden Age Islamic Philosophy (8th c - 13th c)']
const CONTEMPORARY_POLITICAL = [...CONTEMPORARY_WESTERN, 'Contemporary Political Philosophy (19th c - 21st c)']
const AMERICAN_POLITICAL = [...CONTEMPORARY_POLITICAL, 'American Political Philosophy (20th c)']
const PYTHAGOREAN = [...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Pythagorean School (6th - 5th c BC)']
const THOMISM = [...SCHOLASTICISM, 'Thomism (13th c - 21st c)']
const VYASA_SUMMARY = 'Emphasized the interconnectedness of all existence and the pursuit of liberation (moksha) through self-knowledge and righteous action.'
const PHILOSOPHY = ['Philosophy']
const ETHICS = [...PHILOSOPHY, 'Ethics/Moral Philosophy']
const NORMATIVE_ETHICS = [...ETHICS, 'Normative Ethics']
const METAETHICS = [...ETHICS, 'Metaethics']
const APPLIED_ETHICS = [...ETHICS, 'Applied Ethics']
const POLITICAL_PHILOSOPHY = [...PHILOSOPHY, 'Political Philosophy']
const PHILOSOPHY_OF_LAW = [...POLITICAL_PHILOSOPHY, 'Philosophy of Law']
const METAPHYSICS = [...PHILOSOPHY, 'Metaphysics']
const ONTOLOGY = [...METAPHYSICS, 'Ontology']
const COSMOLOGY = [...METAPHYSICS, 'Cosmology']
const PHILOSOPHY_OF_MIND = [...METAPHYSICS, 'Philosophy of Mind']
const PHILOSOPHY_OF_RELIGION = [...PHILOSOPHY, 'Philosophy of Religion']
const EPISTEMOLOGY = [...PHILOSOPHY, 'Epistemology']
const PHILOSOPHY_OF_LANGUAGE = [...PHILOSOPHY, 'Philosophy of Language']
const AESTHETICS = [...PHILOSOPHY, 'Aesthetics']
const METAPHILOSOPHY = [...PHILOSOPHY, 'Metaphilosophy']
const ASTRONOMY = ['Everything', 'Sciences', 'Natural Sciences', 'Astronomy']
const COMPUTER_SCIENCE = ['Everything', 'Sciences', 'Formal Sciences', 'Computer Science']
const MATHEMATICS = ['Everything', 'Sciences', 'Formal Sciences', 'Mathematics']
const SOFTWARE_ENGINEERING = ['Engineering', 'Software Engineering']
const LANGUAGES = ['Humanities', 'Languages']
const MIDDLE_EAST_CONFLICT = ['Contemporary Period (1945 - present)', 'Middle East Conflict (1945 - present)']
const METAPHYSICAL_LIBERTARIANISM_SUMMARY = 'The metaphysical view that free will exists and is incompatible with determinism.'
// `add` entries for built-in children new under `under`, in taxonomy order.
const COGNITIVE_PSYCHOLOGY = ['Psychology', 'Cognitive Psychology']
const COGNITION = [...COGNITIVE_PSYCHOLOGY, 'Cognition']
const TYPES_OF_INTELLIGENCE = [...COGNITION, 'General Intelligence (g)', 'Types of Intelligence']
const EARLY_BRONZE_AGE = ['Bronze Age (3,200 BC - 1,200 BC)', 'Early Bronze Age (3,200 BC - 2,000 BC)']
const ASK_A_DEEP_QUESTION_SUMMARY = 'The first step in the Loop for Understanding: posing a meaningful question that invites the partner to share something real about themselves.'
const EXPRESSIONISM_SUMMARY = 'The view that art expresses the emotions, feelings, or inner states of the artist.'
const JEWISH_PHILOSOPHY_SUMMARY = 'The philosophical thought developing from Jewish theological and ethical traditions.'
const addEach = (under, labels) => labels.map((add) => ({ add, under }))
const addEachToEveryCopy = (under, labels) => labels.map((add) => ({ add, under, everyCopy: true }))
const refileEach = (from, labels, into) => ({ refile: labels.map((label) => [...from, label]), into })
// Groups a philosopher's named ideas under subcategories, given as [label, ideas]
// pairs: stored ideas are regrouped, then each copy gets any subcategory and
// idea it lacks, as addEachToEveryCopy would.
const groupNamedIdeas = (philosopher, groups) => [
  ...groups.map(([into, labels]) => ({ regroup: philosopher, into, labels })),
  ...addEachToEveryCopy(philosopher, groups.map(([into]) => into)),
  ...groups.flatMap(([into, labels]) => addEachToEveryCopy([...philosopher, into], labels)),
]
const ANCIENT_MIGRATION_PERIOD_SUMMARY = 'Characterized by significant movements of various peoples, primarily Germanic tribes, leading to widespread upheaval, the decline of the Western Roman Empire, and the emergence of new political entities across Europe.'

// The admin map's hidden Mossad Killed Kennedy summary, archived off-map.
const ARCHIVED_MOSSAD_SUMMARY = "The theory that Israeli intelligence orchestrated Kennedy's assassination in response to his pressure on Israel to open its Dimona nuclear facility to international inspection."

// Label renames, old label to new. Unlike the migrations below they run once
// per map: the map's root records the last version applied
// (labelMigrationVersion), so a node the owner later gives an old label keeps
// it. A built-in node is renamed only under a parent whose built-in children
// list the new label (or the parent named in LABEL_MIGRATION_PARENTS), so a
// namesake elsewhere in the map is left alone. Personal nodes are never
// renamed, and custom nodes only where their entry there sets `custom`.
// Writes a label's closing year range with spaces: "Kant (1724-1804)" becomes
// "Kant (1724 - 1804)", "(c. 1200-1280)" becomes "(c. 1200 - 1280)".
export const spaceDateRange = (label) => label.replace(/\(((?:c\. |~)?\d{2,4})-(\d{2,4})\)$/, '($1 - $2)')

export const LABEL_MIGRATIONS_BY_VERSION = {
  1: {
    Art: 'Arts',
  },
  2: {
    '3.3 million years ago - 3,200 BC Prehistory': 'Prehistory (3.3 million years ago - 3,200 BC)',
    '3,200 BC - 476 AD Ancient History': 'Ancient History (3,200 BC - 476 AD)',
    '476 - 1453 Medieval Period': 'Medieval Period (476 - 1453)',
    '1453 - present Modern Era': 'Modern Era (1453 - present)',
    '3.3 million years ago - 3,300 BC Stone Age': 'Stone Age (3.3 million years ago - 3,300 BC)',
    '3,300 BC - 3,200 BC Early Bronze Age (Prehistoric)': 'Early Bronze Age (3,300 BC - 3,200 BC)',
    '3.3 million years ago - 10,000 BC Paleolithic Era': 'Paleolithic Era (3.3 million years ago - 10,000 BC)',
    '10,000 BC - 8,000 BC Mesolithic Era': 'Mesolithic Era (10,000 BC - 8,000 BC)',
    '8,000 BC - 4,500 BC Neolithic Era': 'Neolithic Era (8,000 BC - 4,500 BC)',
    '4,500 BC - 3,300 BC Copper Age': 'Copper Age (4,500 BC - 3,300 BC)',
    '3.3 million years ago - 300,000 years ago Lower Paleolithic': 'Lower Paleolithic (3.3 million years ago - 300,000 years ago)',
    '300,000 years ago - 40,000 years ago Middle Paleolithic': 'Middle Paleolithic (300,000 years ago - 40,000 years ago)',
    '40,000 years ago - 10,000 BC Upper Paleolithic': 'Upper Paleolithic (40,000 years ago - 10,000 BC)',
    '300,000 years ago - 120,000 years ago Early Middle Paleolithic': 'Early Middle Paleolithic (300,000 years ago - 120,000 years ago)',
    '120,000 years ago - 40,000 years ago Last Glacial Period (Middle Paleolithic)': 'Last Glacial Period, Middle Paleolithic (120,000 years ago - 40,000 years ago)',
    '40,000 years ago - 10,000 BC Last Glacial Period (Upper Paleolithic)': 'Last Glacial Period, Upper Paleolithic (40,000 years ago - 10,000 BC)',
    '10,875 BC - 10,000 BC Younger Dryas Event (Upper Paleolithic)': 'Younger Dryas Event, Upper Paleolithic (10,875 BC - 10,000 BC)',
    '10,000 BC - 9,675 BC Last Glacial Period End (Mesolithic)': 'Last Glacial Period End, Mesolithic (10,000 BC - 9,675 BC)',
    '10,000 BC - 9,675 BC Younger Dryas Event (Mesolithic)': 'Younger Dryas Event, Mesolithic (10,000 BC - 9,675 BC)',
    '9,675 BC - 9,575 BC Younger Dryas End (Late Mesolithic)': 'Younger Dryas End, Late Mesolithic (9,675 BC - 9,575 BC)',
    '9,675 BC - 8,000 BC Late Mesolithic': 'Late Mesolithic (9,675 BC - 8,000 BC)',
    '4,100 BC - 3,300 BC Sumerian Civilization (Copper Age)': 'Sumerian Civilization (4,100 BC - 3,300 BC)',
    '4,100 BC - 3,300 BC Uruk Period': 'Uruk Period (4,100 BC - 3,300 BC)',
    '4,100 BC - 3,300 BC Predynastic Egypt (Copper Age)': 'Predynastic Egypt (4,100 BC - 3,300 BC)',
    '3,500 BC - 3,300 BC Ebla Civilization (Copper Age)': 'Ebla Civilization (3,500 BC - 3,300 BC)',
    '3,300 BC - 3,200 BC Indus Valley Civilization (Prehistoric)': 'Indus Valley Civilization (3,300 BC - 3,200 BC)',
    '3,300 BC - 3,200 BC Cycladic Civilization (Prehistoric)': 'Cycladic Civilization (3,300 BC - 3,200 BC)',
    '3,200 BC - 1,200 BC Bronze Age (Ancient)': 'Bronze Age (3,200 BC - 1,200 BC)',
    '1,200 BC - 600 BC Iron Age': 'Iron Age (1,200 BC - 600 BC)',
    '3,100 BC - 30 BC Ancient Egypt': 'Ancient Egypt (3,100 BC - 30 BC)',
    '3,500 BC - 539 BC Ancient Mesopotamia': 'Ancient Mesopotamia (3,500 BC - 539 BC)',
    '3,300 BC - 600 AD Ancient India': 'Ancient India (3,300 BC - 600 AD)',
    '2,070 BC - 220 AD Ancient China': 'Ancient China (2,070 BC - 220 AD)',
    '800 BC - 146 BC Ancient Greece': 'Ancient Greece (800 BC - 146 BC)',
    '753 BC - 476 AD Ancient Rome': 'Ancient Rome (753 BC - 476 AD)',
    '476 - 1000 Early Middle Ages': 'Early Middle Ages (476 - 1000)',
    '1000 - 1250 High Middle Ages': 'High Middle Ages (1000 - 1250)',
    '1250 - 1453 Late Middle Ages': 'Late Middle Ages (1250 - 1453)',
    '330 - 1453 Byzantine Empire': 'Byzantine Empire (330 - 1453)',
    '750 - 1258 Islamic Golden Age': 'Islamic Golden Age (750 - 1258)',
    '1453 - 1789 Early Modern Period': 'Early Modern Period (1453 - 1789)',
    '1789 - 1945 Late Modern Period': 'Late Modern Period (1789 - 1945)',
    '1945 - present Contemporary Period': 'Contemporary Period (1945 - present)',
    '1300 - 1600 Renaissance': 'Renaissance (1300 - 1600)',
    '1400 - 1800 Age of Discovery': 'Age of Discovery (1400 - 1800)',
    '1517 - 1648 Reformation': 'Reformation (1517 - 1648)',
    '1637 - 1800 Enlightenment': 'Enlightenment (1637 - 1800)',
    '1543 - 1687 Scientific Revolution': 'Scientific Revolution (1543 - 1687)',
    '1760 - 1840 Industrial Revolution': 'Industrial Revolution (1760 - 1840)',
    '1774 - 1849 Age of Revolutions': 'Age of Revolutions (1774 - 1849)',
    '1800 - 1945 Imperialism': 'Imperialism (1800 - 1945)',
    '1914 - 1918 World War I': 'World War I (1914 - 1918)',
    '1918 - 1939 Interwar Period': 'Interwar Period (1918 - 1939)',
    '1939 - 1945 World War II': 'World War II (1939 - 1945)',
    'Ethics': 'Ethics/Moral Philosophy',
    'Gettier Problem': 'The Gettier Problem',
    'Virtue Ethics': 'Aristotle\'s Virtue Ethics',
    'Deontology': 'Kant\'s Deontology',
    'Alternate Theory: Israel Killed Kennedy': 'Alternate Theories',
    'Ockham\'s Radical Nominalism': 'Ockham\'s Conceptualism',
    'Free Will': 'Free Will vs. Determinism',
    '1947 - 1991 Cold War': 'Cold War Era (1947 - 1991)',
    'Cold War (1947 - 1991)': 'Cold War Era (1947 - 1991)',
    '1991 - 2001 Post-Cold War Era': 'Post-Cold War Era (1991 - 2001)',
    '2001 - present 21st Century': '21st Century (2001 - present)',
  },
  3: {
    'First Trump Presidency (2016 - 2020)': 'First Trump Presidency (2017 - 2021)',
    'Migration Period (500 - 750)': 'Migration Period (c. 375 - 568)',
    'Migration Period (750 - 800)': 'Rise of the Carolingians (750 - 800)',
  },
  4: {
    'Jürgen Habermas (1929-present)': 'Jürgen Habermas (1929-2026)',
    'V. Y. Mudimbe (1941-present)': 'V. Y. Mudimbe (1941-2025)',
    'Paulin J. Hountondji (1942-present)': 'Paulin J. Hountondji (1942-2024)',
    'Li Zehou (1930-present)': 'Li Zehou (1930-2021)',
  },
  // "Insurance" was both a smart-contract application and a business sector,
  // and "Optical Cusp" both a geometric-optics topic and a DMT resonance
  // example, each with one shared entry; the second of each gets its own label.
  5: {
    Insurance: 'Insurance|Financial',
    'Optical Cusp': 'Optical Cusp|Resonance Stimuli',
  },
  // Date ranges such as "(1844-1900)" are written "(1844 - 1900)", the map's norm.
  6: spaceDateRange,
}

// The parent of a renamed label that its built-in parent no longer lists.
// `custom` lets the rename reach the owner's own custom node (never a Personal
// one), for a fix the owner asked for.
const LABEL_MIGRATION_PARENTS = {
  '21st Century (2001 - present)': { parent: 'Contemporary Period (1945 - present)' },
  // Owner-requested date correction from PR #8: terms run inauguration to inauguration, so 2017 - 2021.
  // The one deliberate rename of an owner-made node, limited to this parent and run once per map.
  'First Trump Presidency (2017 - 2021)': { parent: 'America During the Post-Cold War Era', custom: true },
}

export const STRUCTURAL_MIGRATIONS_BY_VERSION = {
  3: [
    { label: 'Emotions', homePath: ['Psychology'] },
    { label: 'Emotional Regulation', homePath: ['Psychology', 'Emotions'] },
  ],
  4: [
    { label: 'Front-End Frameworks', homePath: ['Applied Sciences', 'Engineering', 'Software Engineering', 'Software Development/Programming', 'Packages', 'Frameworks'] },
    { label: 'Python', homePath: ['Programming Languages', 'Imperative Languages', 'Object-Oriented'] },
    { label: 'Node.js', homePath: ['Software Development/Programming', 'Runtime Environments'], dropBareCopies: true },
    { label: 'Asynchronous Operations', homePath: ['JavaScript', 'Control Flow'] },
  ],
  5: [
    {
      rename: [...PERSONALITY_ARCHETYPES, 'Jungian Archetypes'],
      label: MARK_PEARSON.at(-1),
      dropSummaries: [JUNGIAN_ARCHETYPES_SUMMARY, `${JUNGIAN_ARCHETYPES_SUMMARY}  See: Jung's Analytical Psychology under Depth Psychology.`],
    },
    { add: ARCHETYPE_COMBINATIONS.at(-1), under: PERSONALITY_ARCHETYPES },
    { move: [...MARK_PEARSON, 'Combinations|Jungian'], into: ARCHETYPE_COMBINATIONS },
    { move: [...MARK_PEARSON, 'Combinations of Combinations'], into: ARCHETYPE_COMBINATIONS },
    { move: [...MARK_PEARSON_FIGURES, 'The Healer'], into: ARCHETYPE_COMBINATIONS },
    { remove: [...MARK_PEARSON, 'The Archetypes of Orientation'] },
    { rename: [...MARK_PEARSON_FIGURES, 'The Trickster'], label: 'The Jester', dropSummaries: [TRICKSTER_SUMMARY] },
    { rename: [...MARK_PEARSON_FIGURES, 'The Wise Old Man/Sage'], label: 'The Sage', dropSummaries: [WISE_OLD_MAN_SUMMARY] },
    { rename: MARK_PEARSON_FIGURES, label: MARK_PEARSON_FIGURES.at(-1), dropSummaries: [UNIVERSAL_FIGURES_SUMMARY] },
    { rename: [...MARK_PEARSON_FIGURES, 'The Hero'], label: 'The Hero|Mark & Pearson', dropSummaries: [JUNGIAN_HERO_SUMMARY] },
    { remove: [...MARK_PEARSON_FIGURES, 'The Child'], mergeInto: JUNG_ARCHETYPAL_FIGURES },
    { remove: [...MARK_PEARSON_FIGURES, 'The Great Mother'], mergeInto: JUNG_ARCHETYPAL_FIGURES },
    { add: 'The Caregiver', under: MARK_PEARSON_FIGURES },
    { add: 'The Magician', under: MARK_PEARSON_FIGURES },
    { add: 'The Ruler', under: MARK_PEARSON_FIGURES },
    { rename: [...PANAS_RESULTS, 'Cheerleader Archetype'], label: 'Self-fulfilling (Cheerleader)' },
    { rename: [...PANAS_RESULTS, 'Mad Scientist Archetype'], label: 'High affective (Mad Scientist)' },
    { rename: [...PANAS_RESULTS, 'Judge/Surgeon Archetype'], label: 'Low affective (Judge/Surgeon)' },
    { rename: [...PANAS_RESULTS, 'Poet Archetype'], label: 'Self-destructive (Poet)' },
  ],
  6: [
    // 1994 is after the Cold War; the copy under the post-Cold War Rwanda node stays.
    { remove: ['Rwanda During the Cold War Era', RWANDAN_GENOCIDE], mergeInto: ['Rwanda During the Post-Cold War Era'] },
    // One Migration Period, under the medieval Late Antiquity; the ancient copy merges into it.
    {
      remove: ['Late Antiquity (250 - 500 AD)', 'Migration Period (300 - 500 AD)'],
      mergeInto: ['History', 'Medieval Period (476 - 1453)', 'Early Middle Ages (476 - 1000)', 'Late Antiquity (500 - 750)'],
      as: 'Migration Period (c. 375 - 568)',
      summary: ANCIENT_MIGRATION_PERIOD_SUMMARY,
    },
  ],
  7: [
    // The admin map's old JFK assassination, Church Committee, Dimona and
    // Aliyahs children lost their parents; put them back in the tree. The
    // hidden Mossad theory is too speculative to restore (archived off-map).
    { rehomeOrphans: true, dropArchived: [{ label: 'Mossad Killed Kennedy', summary: ARCHIVED_MOSSAD_SUMMARY }] },
  ],
  8: [
    // Film and Video Games are media arts, not visual arts: Fine Arts held only
    // Film, and Interactive Art is for gallery installations.
    { add: MEDIA_ARTS.at(-1), under: MEDIA_ARTS.slice(0, -1) },
    { move: [...FINE_ARTS, 'Film'], into: MEDIA_ARTS },
    { move: ['Arts', 'Visual Arts', 'Digital Art', 'Interactive Art', 'Video Games'], into: MEDIA_ARTS },
    { add: 'Film', under: MEDIA_ARTS },
    { add: 'Video Games', under: MEDIA_ARTS },
    { remove: FINE_ARTS, summary: FINE_ARTS_SUMMARY },
  ],
  10: [
    // Isaiah 14:29 warns the Philistines; the admin map's custom verse node sat
    // under the Assyria oracle.
    { move: [...ISAIAH_ORACLES, '14:24–27 (The Oracle Against Assyria)', '29'], id: 5076, into: [...ISAIAH_ORACLES, '14:28–32 (The Oracle Against Philistia)'] },
    // Job's replies are 6–7, 9–10, 12–14, 16–17, 19, 21 and then 23–24.
    { rename: ['22–27 (The Third Cycle of Speeches)', '23–24 (Job\'s Sixth Response)'], label: '23–24 (Job\'s Seventh Response)' },
    // John 18:15-27 holds all three denials, only the first of them at the gate.
    {
      rename: ['John', '18:15-27 (Peter\'s First Denial and High Priest Questioning)'],
      label: '18:15-27 (Peter\'s Denials and Jesus Before Annas)',
      dropSummaries: [PETERS_DENIALS_SUMMARY],
    },
    { add: '21 (The King\'s Joy in God\'s Strength)', under: ['1–41 (Book I: Genesis Comparison)', '19–24 (God\'s Glory, Law, and Kingship)'] },
    // The Sermon on the Mount is Matthew 5–7 and opens with the Beatitudes.
    { rename: [...GALILEAN_MINISTRY, '5:13–7:27 (The Sermon on the Mount)'], label: '5–7 (The Sermon on the Mount)' },
    { label: '5:1–12 (The Beatitudes)', homePath: [...GALILEAN_MINISTRY, '5–7 (The Sermon on the Mount)'] },
  ],
  11: [
    // The darśana founders are classical, not Vedic: date them by their sūtras
    // and give each its school under Classical Indian Philosophy.
    { rename: [...VEDIC, 'Vyasa (1500 BC)'], label: 'Bādarāyaṇa (Vyāsa) (c. 2nd c BC)', dropSummaries: [VYASA_SUMMARY] },
    { rename: [...VEDIC, 'Kapila (7th c BC)'], label: 'Kapila (legendary, c. 6th c BC)' },
    { rename: [...VEDIC, 'Gautama (6th c BC)'], label: 'Akṣapāda Gautama (c. 2nd c AD)' },
    { rename: [...VEDIC, 'Kanada (6th c BC)'], label: 'Kaṇāda (c. 2nd c BC)' },
    { rename: [...VEDIC, 'Jaimini (6th c BC)'], label: 'Jaimini (c. 2nd c BC)' },
    // New traditions, schools and figures under built-in parents that are already stored.
    ...addEach(HISTORY_OF_PHILOSOPHY, [
      'Early Africana Philosophy (c. 24th c BC - 19th c)',
      'Jewish Philosophy (1st c - 21st c)',
      'Byzantine Philosophy (4th c - 15th c)',
      'Korean Philosophy (7th c - 19th c)',
      'Classical and Medieval Japanese Philosophy (794 - 1603)',
      'Latin American and Iberian Philosophy (16th c - 21st c)',
    ]),
    ...addEach(CLASSICAL_CHINESE, ['Mohism (5th c BC - 3rd c BC)', 'School of Names (4th c BC - 3rd c BC)']),
    ...addEach(CLASSICAL_GREEK, ['Cyrenaics (4th c BC - 3rd c BC)']),
    ...addEach(HELLENISTIC, ['Peripatetic School (335 BC - 3rd c AD)']),
    ...addEach([...HELLENISTIC, 'Skepticism (4th c BC - 3rd c AD)'], ['Academic Skepticism (3rd c BC - 1st c BC)']),
    ...addEach(CLASSICAL_INDIAN, [
      'Sāṃkhya (c. 6th c BC - 16th c AD)',
      'Mīmāṃsā (c. 2nd c BC - present)',
      'Vaiśeṣika (c. 2nd c BC - 10th c AD)',
      'Yoga (c. 2nd c BC - present)',
      'Early Vedānta (c. 2nd c BC - 8th c AD)',
      'Nyāya (c. 2nd c AD - 10th c AD)',
    ]),
    ...addEach(INDIAN_BUDDHISM, ['Asaṅga (4th c AD)', 'Buddhaghosa (5th c AD)', 'Candrakīrti (c. 600 AD - c. 650 AD)', 'Dharmakīrti (7th c AD)']),
    ...addEach(IMPERIAL_CHINESE, ['Neo-Daoism/Xuanxue (3rd c - 4th c)']),
    ...addEach([...IMPERIAL_CHINESE, 'Neo-Confucianism (960 - present)'], ['Lu Xiangshan (1139 - 1193)', 'Wang Fuzhi (1619 - 1692)', 'Dai Zhen (1724 - 1777)']),
    ...addEach(MEDIEVAL_WESTERN, ['Medieval Mysticism (13th c - 15th c)']),
    ...addEach(SCHOLASTICISM, ['Early Scholasticism (11th c - 12th c)']),
    ...addEach([...SCHOLASTICISM, 'Nominalism (11th c - 21st c)'], ['Jean Buridan (c. 1300-c. 1360)']),
    ...addEach(GOLDEN_AGE_ISLAMIC, ['Kalām (8th c - present)']),
    ...addEach(MEDIEVAL_INDIAN, ['Tibetan Buddhist Philosophy (8th c - present)']),
    ...addEach([...HISTORY_OF_PHILOSOPHY, 'Post-Classical Islamic Philosophy (13th c - 19th c)'], ['Ibn Taymiyya (1263 - 1328)']),
    ...addEach([...HISTORY_OF_PHILOSOPHY, 'Western Renaissance Philosophy (15th c - 16th c)'], ['Nicholas of Cusa (1401 - 1464)']),
    ...addEach(EARLY_MODERN, ['Modern Natural Law (17th c - 18th c)']),
    ...addEach([...EARLY_MODERN, 'Continental Rationalism (17th c)'], ['Nicolas Malebranche (1638 - 1715)', 'Pierre Bayle (1647 - 1706)']),
    ...addEach([...EARLY_MODERN, 'British Empiricism (17th c - 18th c)'], ['Francis Bacon (1561 - 1626)']),
    ...addEach([...EARLY_MODERN, 'The Enlightenment (18th c)'], ['Giambattista Vico (1668 - 1744)', 'Edmund Burke (1729 - 1797)', 'Johann Gottfried Herder (1744 - 1803)']),
    ...addEach(LATE_MODERN, ['Positivism (1830s - 1900s)', 'Anarchism (1840s - present)', 'British Idealism (1860s - 1920s)', 'Process and Life Philosophy (1880s - present)']),
    ...addEach([...LATE_MODERN, 'Transcendentalism (1830s-1860s)'], ['Ralph Waldo Emerson (1803 - 1882)']),
    ...addEach([...HISTORY_OF_PHILOSOPHY, 'Modern Indian Philosophy (19th c - 21st c)'], ['K. C. Bhattacharya (1875 - 1949)', 'Bimal Krishna Matilal (1935 - 1991)']),
    ...addEach([...HISTORY_OF_PHILOSOPHY, 'Modern Japanese Philosophy (19th c - 21st c)'], ['D. T. Suzuki (1870 - 1966)']),
    ...addEach([...HISTORY_OF_PHILOSOPHY, 'Modern Islamic Philosophy (20th c - 21st c)'], ['Seyyed Hossein Nasr (1933-present)']),
    ...addEach([...HISTORY_OF_PHILOSOPHY, 'Modern African Philosophy (20th c - 21st c)'], [
      'Placide Tempels (1906 - 1977)',
      'Léopold Sédar Senghor (1906 - 2001)',
      'Kwame Nkrumah (1909 - 1972)',
      'Frantz Fanon (1925 - 1961)',
      'Kwame Gyekye (1939 - 2019)',
      'Henry Odera Oruka (1944 - 1995)',
    ]),
    ...addEach(ANALYTIC, [
      'Logical Positivism (1920s - 1950s)',
      'Ordinary Language Philosophy (1940s - 1960s)',
      'Philosophy of Science (20th c - present)',
      'Virtue Ethics Revival (1958 - present)',
      'Philosophy of Mind (20th c - present)',
      'Analytic Philosophy of Religion (1960s - present)',
    ]),
    ...addEach(CONTEMPORARY_POLITICAL, ['Classical Liberalism (17th c - present)']),
    ...addEach(CONTINENTAL, ['Hermeneutics (19th c - present)', 'Structuralism (1910s - 1970s)', 'Feminist Philosophy (20th c - present)']),
    ...addEach([...CONTINENTAL, 'Phenomenology (19th c - present)'], ['Franz Brentano (1838 - 1917)', 'Max Scheler (1874 - 1928)', 'Emmanuel Levinas (1906 - 1995)', 'Maurice Merleau-Ponty (1908 - 1961)']),
    // Stored figures move to their one home with their ids, notes and subtrees;
    // a duplicate copy (Shankara under Vedic, Proclus under Neoplatonism) merges in.
    { label: 'Bādarāyaṇa (Vyāsa) (c. 2nd c BC)', homePath: [...CLASSICAL_INDIAN, 'Early Vedānta (c. 2nd c BC - 8th c AD)'] },
    { label: 'Kapila (legendary, c. 6th c BC)', homePath: [...CLASSICAL_INDIAN, 'Sāṃkhya (c. 6th c BC - 16th c AD)'] },
    { label: 'Akṣapāda Gautama (c. 2nd c AD)', homePath: [...CLASSICAL_INDIAN, 'Nyāya (c. 2nd c AD - 10th c AD)'] },
    { label: 'Kaṇāda (c. 2nd c BC)', homePath: [...CLASSICAL_INDIAN, 'Vaiśeṣika (c. 2nd c BC - 10th c AD)'] },
    { label: 'Jaimini (c. 2nd c BC)', homePath: [...CLASSICAL_INDIAN, 'Mīmāṃsā (c. 2nd c BC - present)'] },
    { label: 'Adi Shankara (788 AD - 820 AD)', homePath: [...MEDIEVAL_INDIAN, 'Vedanta Schools (8th c - present)'] },
    { label: 'Proclus (412 AD - 485 AD)', homePath: LATE_NEOPLATONISM },
    // Hobbes, Gassendi and Goodman are not medieval nominalists. Gassendi, who
    // revived Epicurus, and Goodman share migration 12's homes for them.
    { label: 'Pierre Gassendi (1592 - 1655)', homePath: [...HELLENISTIC, 'Epicureanism (306 BC - present)'] },
    { label: 'Thomas Hobbes (1588 - 1679)', homePath: [...EARLY_MODERN, 'British Empiricism (17th c - 18th c)'] },
    { label: 'Nelson Goodman (1906 - 1998)', homePath: [...ANALYTIC, 'Philosophy of Science (20th c - present)'] },
    { label: 'Hans-Georg Gadamer (1900 - 2002)', homePath: [...CONTINENTAL, 'Hermeneutics (19th c - present)'] },
  ],
  12: [
    // Figures that sat loose under a period or tradition beside its schools
    // move into a school: an existing one, or a new subgroup the sources name.
    // Each refile moves the built-in copies stored in the figure's old place,
    // with their ids, notes and subtrees; the subgroups are also added under
    // parents already expanded, for maps that never stored the figures.
    ...addEach(CLASSICAL_GREEK, ['The Academy (c. 387 BC - 1st c BC)']),
    ...addEach(CLASSICAL_INDIAN, ['Vyākaraṇa/Grammarian School (c. 4th c BC - 18th c AD)']),
    ...addEach(SCHOLASTICISM, ['High Scholasticism (13th c - 14th c)']),
    ...addEach(GOLDEN_AGE_ISLAMIC, ['Falsafa (9th c - 12th c)']),
    ...addEach(MEDIEVAL_INDIAN, ['Shaiva Philosophy (9th c - present)']),
    ...addEach(ANALYTIC, [
      'Early Analytic Philosophy (1870s - 1930s)',
      'Philosophy of Logic and Mathematics (20th c - present)',
      'Philosophy of Language (20th c - present)',
      'Analytic Epistemology (20th c - present)',
      'Analytic Ethics (20th c - present)',
    ]),
    ...addEach(CONTEMPORARY_POLITICAL, [
      'Civic Republicanism (15th c - present)',
      'Conservatism (18th c - present)',
      'Objectivism (1940s - present)',
      'Communitarianism (1980s - present)',
    ]),
    ...addEach(AMERICAN_POLITICAL, ['Liberal Egalitarianism (1970s - present)']),
    ...addEach(CONTINENTAL, ['Christian Platonism and Religious Thought (20th c)']),
    refileEach(PRE_SOCRATIC, ['Heraclitus of Ephesus (535 BC - 475 BC)'], [...PRE_SOCRATIC, 'Milesian School/Ionian School (6th c BC)']),
    refileEach(CLASSICAL_GREEK, ['Plato (~428 BC - ~347 BC)'], [...CLASSICAL_GREEK, 'The Academy (c. 387 BC - 1st c BC)']),
    refileEach(CLASSICAL_GREEK, ['Aristotle (384 BC - 322 BC)'], [...HELLENISTIC, 'Peripatetic School (335 BC - 3rd c AD)']),
    refileEach(CLASSICAL_INDIAN, ['Bhartṛhari (c. 5th c AD)'], [...CLASSICAL_INDIAN, 'Vyākaraṇa/Grammarian School (c. 4th c BC - 18th c AD)']),
    refileEach(SCHOLASTICISM, ['Albertus Magnus (c. 1200 - 1280)', 'Roger Bacon (c. 1214 - 1292)', 'Bonaventure (c. 1217 - 1274)', 'Marsilius of Padua (c. 1275 - 1342)'], [...SCHOLASTICISM, 'High Scholasticism (13th c - 14th c)']),
    refileEach(GOLDEN_AGE_ISLAMIC, ['Al-Ghazali (1058 - 1111)'], [...GOLDEN_AGE_ISLAMIC, 'Kalām (8th c - present)']),
    refileEach(GOLDEN_AGE_ISLAMIC, [
      'Al-Kindi (801 - 873)',
      'Al-Farabi (872 - 950)',
      'Avicenna (Ibn Sina) (980 - 1037)',
      'Ibn Bajjah (Avempace) (1085 - 1138)',
      'Ibn Tufail (1105 - 1185)',
      'Ibn Rushd (Averroes) (1126 - 1198)',
    ], [...GOLDEN_AGE_ISLAMIC, 'Falsafa (9th c - 12th c)']),
    refileEach(MEDIEVAL_INDIAN, ['Abhinavagupta (c. 950 - 1016)', 'Basava (1131 - 1167)'], [...MEDIEVAL_INDIAN, 'Shaiva Philosophy (9th c - present)']),
    refileEach(MEDIEVAL_INDIAN, ['Gangesha Upadhyaya (13th c - 14th c)'], [...MEDIEVAL_INDIAN, 'Nyaya and Vaisheshika (10th c - present)']),
    refileEach(EARLY_MODERN, ['Joseph Butler (1692 - 1752)'], [...EARLY_MODERN, 'The Enlightenment (18th c)']),
    refileEach(LATE_MODERN, ['Herbert Spencer (1820 - 1903)'], [...LATE_MODERN, 'Utilitarianism (18th c - present)']),
    refileEach(ANALYTIC, ['Alfred North Whitehead (1861 - 1947)'], [...LATE_MODERN, 'Process and Life Philosophy (1880s - present)']),
    refileEach(ANALYTIC, [
      'Bernard Bolzano (1781 - 1848)',
      'Gottlob Frege (1848 - 1925)',
      'Bertrand Russell (1872 - 1970)',
      'G. E. Moore (1873 - 1958)',
      'Ludwig Wittgenstein (1889 - 1951)',
    ], [...ANALYTIC, 'Early Analytic Philosophy (1870s - 1930s)']),
    refileEach(ANALYTIC, ['Rudolf Carnap (1891 - 1970)'], [...ANALYTIC, 'Logical Positivism (1920s - 1950s)']),
    refileEach(ANALYTIC, ['Alfred Tarski (1901 - 1983)', 'Kurt Gödel (1906 - 1978)'], [...ANALYTIC, 'Philosophy of Logic and Mathematics (20th c - present)']),
    refileEach(ANALYTIC, ['P. F. Strawson (1919 - 2006)'], [...ANALYTIC, 'Ordinary Language Philosophy (1940s - 1960s)']),
    refileEach(ANALYTIC, ['Willard Van Orman Quine (1908 - 2000)', 'Donald Davidson (1917 - 2003)', 'Saul Kripke (1940 - 2022)', 'David Lewis (1941 - 2001)'], [...ANALYTIC, 'Philosophy of Language (20th c - present)']),
    refileEach(ANALYTIC, ['Hilary Putnam (1926 - 2016)'], [...ANALYTIC, 'Philosophy of Mind (20th c - present)']),
    refileEach(ANALYTIC, ['Wilfrid Sellars (1912 - 1989)', 'Edmund Gettier (1927 - 2021)'], [...ANALYTIC, 'Analytic Epistemology (20th c - present)']),
    refileEach(ANALYTIC, ['Bernard Williams (1929 - 2003)', 'Derek Parfit (1942 - 2017)'], [...ANALYTIC, 'Analytic Ethics (20th c - present)']),
    {
      refile: [[...AMERICAN_POLITICAL, 'Walter Lippmann (1889 - 1974)'], [...CONTEMPORARY_POLITICAL, 'Isaiah Berlin (1909 - 1997)']],
      into: [...CONTEMPORARY_POLITICAL, 'Classical Liberalism (17th c - present)'],
    },
    refileEach(CONTEMPORARY_POLITICAL, ['Alexis de Tocqueville (1805 - 1859)', 'Hannah Arendt (1906 - 1975)'], [...CONTEMPORARY_POLITICAL, 'Civic Republicanism (15th c - present)']),
    refileEach(CONTEMPORARY_POLITICAL, ['Leo Strauss (1899 - 1973)', 'Michael Oakeshott (1901 - 1990)'], [...CONTEMPORARY_POLITICAL, 'Conservatism (18th c - present)']),
    refileEach(CONTEMPORARY_POLITICAL, ['Ayn Rand (1905 - 1982)'], [...CONTEMPORARY_POLITICAL, 'Objectivism (1940s - present)']),
    refileEach(CONTEMPORARY_POLITICAL, ['Charles Taylor (1931-present)'], [...CONTEMPORARY_POLITICAL, 'Communitarianism (1980s - present)']),
    {
      refile: [[...AMERICAN_POLITICAL, 'John Rawls (1921 - 2002)'], [...CONTEMPORARY_POLITICAL, 'Martha Nussbaum (1947-present)']],
      into: [...AMERICAN_POLITICAL, 'Liberal Egalitarianism (1970s - present)'],
    },
    refileEach(CONTINENTAL, ['Simone Weil (1909 - 1943)', 'René Girard (1923 - 2015)'], [...CONTINENTAL, 'Christian Platonism and Religious Thought (20th c)']),
  ],
  13: [
    // Pre-Socratic figures new to schools a stored map may already have expanded.
    ...addEach([...PRE_SOCRATIC, 'Milesian School/Ionian School (6th c BC)'], ['Archelaus (~450 BC)', 'Diogenes of Apollonia (~440 BC)']),
    ...addEach([...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Pythagorean School (6th - 5th c BC)'], ['Philolaus (~470 BC - ~385 BC)']),
    ...addEach([...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Eleatic School (5th c BC)'], ['Melissus of Samos (~440 BC)']),
  ],
  14: [
    // One node per concept, each kept where a specialist would file it.
    { label: 'Statistics', homePath: ['Sciences', 'Formal Sciences'] },
    { label: 'Executive Functions', homePath: COGNITIVE_PSYCHOLOGY },
    // The neuroscience Cognition holds the admin map's General Intelligence (g)
    // branch; its built-in Intelligence folds into that branch.
    { label: 'Cognition', homePath: COGNITIVE_PSYCHOLOGY },
    { remove: [...COGNITION, 'Intelligence', 'Fluid Intelligence'], mergeInto: TYPES_OF_INTELLIGENCE },
    { remove: [...COGNITION, 'Intelligence', 'Crystallized Intelligence'], mergeInto: TYPES_OF_INTELLIGENCE },
    { remove: [...COGNITION, 'Intelligence'] },
    { label: 'Cognitive Behavioral Therapy (CBT)', homePath: ['Psychotherapy', 'Behavioral Therapy'] },
    { remove: ['Components of Emotions', 'Qualia'] },
    { remove: ['Workaround|Negativity Bias', 'Gratitude'] },
    { remove: ['Emotional Intimacy', 'Esteem'] },
    { remove: ['Happiness', 'Gratitude', 'Admiration'] },
    { remove: ['Manipulation Techniques/Strategies', 'Indirect', 'Projection'] },
    { remove: ['Manipulation Techniques/Strategies', 'Indirect', 'Scapegoating'] },
    { remove: ['Loop for Understanding', 'Ask a Deep Question'], summary: ASK_A_DEEP_QUESTION_SUMMARY },
    { remove: ['Loop for Understanding', 'Ask Follow-Up Questions'], mergeInto: ['Demonstrating Active Listening'] },
    { remove: ['Specific Persuasion Tactics', 'Emotional Appeals'] },
    { remove: ['Aristotle\'s Virtue Ethics', 'Aristotelian Ethics'] },
    { remove: ['Aristotle\'s Virtue Ethics', 'Practical Wisdom'] },
    { move: ['Aesthetics', 'Expression Theory'], into: ['Aesthetics', 'Art Theory'] },
    { remove: ['Art Theory', 'Expressionism'], summary: EXPRESSIONISM_SUMMARY },
    { remove: ['Judaism', 'Jewish Philosophy'], summary: JEWISH_PHILOSOPHY_SUMMARY },
    { remove: ['Ancient History (3,200 BC - 476 AD)', 'Late Antiquity (250 - 500 AD)'] },
    {
      remove: ['Prehistory (3.3 million years ago - 3,200 BC)', 'Early Bronze Age (3,300 BC - 3,200 BC)'],
      mergeInto: EARLY_BRONZE_AGE.slice(0, -1),
      as: EARLY_BRONZE_AGE.at(-1),
    },
    { rename: [...EARLY_BRONZE_AGE, 'Indus Valley Civilization (3,300 BC - 3,200 BC)'], label: 'Indus Valley Civilization (3,300 BC - 2,000 BC)' },
    { rename: [...EARLY_BRONZE_AGE, 'Cycladic Civilization (3,300 BC - 3,200 BC)'], label: 'Cycladic Civilization (3,300 BC - 2,000 BC)' },
    ...addEach(EARLY_BRONZE_AGE, ['Indus Valley Civilization (3,300 BC - 2,000 BC)', 'Cycladic Civilization (3,300 BC - 2,000 BC)']),
    { move: ['Neuroscience', 'Systems/Cognitive Neuroscience', 'Cognitive Neuroscience'], into: ['Biology', 'Neuroscience'] },
    { remove: ['Neuroscience', 'Systems/Cognitive Neuroscience'] },
    { remove: ['Smart Contract Development', 'Security'] },
    // JavaScript keeps its built-in ternary node; Solidity's own sits under Syntax > Operators.
    { remove: ['Solidity', 'Data Types', 'Functions', 'Control Flow', 'Conditional Statements', 'Conditional Operator/Ternary Operator'], exclude: true },
    { remove: ['Browser Environment|auth', 'Local Storage|auth'] },
    { remove: ['Browser Environment|auth', 'Session Storage|auth'] },
    { remove: ['CLI Tools', 'TypeScript|cli'] },
    // The opcode and Solidity's keccak256() differ; a suffixed label gives the opcode its own summary.
    { rename: ['opcodes (operation codes)', 'keccak256'], label: 'keccak256|opcode' },
  ],
  15: [
    // Each philosopher's named ideas. The philosophers were leaves, and a copy
    // saved from the label editor is custom, so it showed none of them.
    ...addEachToEveryCopy([...EARLY_AFRICANA, 'Ptahhotep (c. 24th c BC)'], ['Ma\'at']),
    ...addEachToEveryCopy([...EARLY_AFRICANA, 'Anton Wilhelm Amo (c. 1703-c. 1759)'], ['Impassivity of the Mind']),
    ...addEachToEveryCopy([...EARLY_AFRICANA, 'Frederick Douglass (1818 - 1895)'], ['Composite Nationality']),
    ...addEachToEveryCopy([...EARLY_AFRICANA, 'W. E. B. Du Bois (1868 - 1963)'], ['Double Consciousness', 'Psychological Wage', 'Talented Tenth']),
    ...addEachToEveryCopy([...VEDIC, 'Yajnavalkya (8th c BC)'], ['Atman', 'Atman-Brahman Identity', 'Karma', 'Neti Neti']),
    ...addEachToEveryCopy([...DAOISM, 'Laozi (Lao Tzu) (6th c BC)'], ['Dao', 'Wu Wei', 'Ziran']),
    ...addEachToEveryCopy([...DAOISM, 'Zhuangzi (Chuang Tzu) (369 BC - 286 BC)'], ['Butterfly Dream', 'Cook Ding', 'Happy Fish Debate', 'Perspectivism (Qiwulun)', 'Usefulness of the Useless']),
    ...addEachToEveryCopy([...CONFUCIANISM, 'Confucius (Kong Fuzi) (551 BC - 479 BC)'], ['Filial Piety', 'Golden Rule (Shu)', 'Junzi', 'Li', 'Rectification of Names', 'Ren', 'Rule by Virtue']),
    ...addEachToEveryCopy([...CONFUCIANISM, 'Mencius (Mengzi) (372 BC - 289 BC)'], [
      'Child at the Well', 'Constant Means, Constant Heart', 'Extension', 'Fish and Bear\'s Paw', 'Flood-like Qi', 'Four Sprouts', 'Graded Love',
      'Great Body and Small Body', 'Human Nature Is Good', 'Mandate of Heaven', 'Ox Mountain', 'Right of Revolution', 'Righteousness over Profit',
    ]),
  ],
  16: [
    // Xunzi's named ideas, stored the same way as migration 15's.
    ...addEachToEveryCopy([...CONFUCIANISM, 'Xunzi (Xun Kuang) (3rd c BC)'], [
      'Division of Heaven and Humans',
      'Emptiness, Unity and Stillness',
      'Fen',
      'Heavenly Ruler',
      'Human Nature Is Bad',
      'Li|xunzi',
      'Obscuration',
      'Potter and Clay',
      'Rectification of Names|xunzi',
      'Rule of Man',
      'The Man in the Street Can Become Yu',
      'Warped Wood',
      'Wei',
    ]),
  ],
  17: [
    // Dong Zhongshu's named ideas, stored the same way as migration 15's.
    ...addEachToEveryCopy([...CONFUCIANISM, 'Dong Zhongshu (179 BC - 104 BC)'], [
      'Dismiss the Hundred Schools',
      'Five Constants',
      'Heaven Does Not Change, Nor Does the Way',
      'Rice and Grain',
      'Subtle Words and Great Meaning',
      'Three Bonds',
      'Tianren Ganying',
      'Uncrowned King',
      'Virtue Primary, Punishment Secondary',
      'Zaiyi',
    ]),
  ],
  18: [
    // Mozi's named ideas, stored the same way as migration 15's.
    ...addEachToEveryCopy([...CLASSICAL_CHINESE, 'Mohism (5th c BC - 3rd c BC)', 'Mozi (Mo Di) (c. 470 BC - c. 391 BC)'], [
      'Fa',
      'Fei Gong',
      'Fei Ming',
      'Fei Yue',
      'Jian Ai',
      'Jie Yong',
      'Jie Zang',
      'Ming Gui',
      'San Biao',
      'Shang Tong',
      'Shang Xian',
      'Tian Zhi',
      'Zhu',
    ]),
  ],
  19: [
    // Hui Shi's named ideas, stored the same way as migration 15's.
    ...addEachToEveryCopy([...CLASSICAL_CHINESE, 'School of Names (4th c BC - 3rd c BC)', 'Hui Shi (c. 370 BC - c. 310 BC)'], [
      'Fan Ai',
      'Great One',
      'Great Sameness and Difference',
      'One Body',
      'Pi',
      'Quarrel on a Snail\'s Horns',
      'Small One',
      'Small Sameness and Difference',
      'Wu Qing',
    ]),
  ],
  20: [
    // Gongsun Long's named ideas, stored the same way as migration 15's.
    ...addEachToEveryCopy([...CLASSICAL_CHINESE, 'School of Names (4th c BC - 3rd c BC)', 'Gongsun Long (c. 320 BC - c. 250 BC)'], [
      'Chicken Has Three Legs',
      'Kuang Ju',
      'Ming Shi',
      'Separating Hard and White',
      'White Horse Paradox',
      'Yan Bing',
      'Zang Has Three Ears',
      'Zhi Wu',
    ]),
  ],
  21: [
    // Shang Yang's named ideas, stored the same way as migration 15's.
    ...addEachToEveryCopy([...CLASSICAL_CHINESE, 'Legalism (4th c BC - 3rd c BC)', 'Shang Yang (390 BC - 338 BC)'], [
      'Bian Fa',
      'Fu Guo Qiang Bing',
      'Jun Gong Jue',
      'Lianzuo',
      'Ming Li',
      'Nong Zhan',
      'Ruo Min',
      'Six Lice',
      'Xi Mu Li Xin',
      'Yi Xing',
      'Yi Xing Qu Xing',
      'Yi Zhan Qu Zhan',
    ]),
  ],
  22: [
    // Philosophers with more than 6 named ideas get thematic subcategories
    // (the grouping rule in App.jsx). Stored ideas move under them with their
    // ids, notes and subtrees; copies that never stored the ideas get them
    // there. Han Fei's named ideas arrive already grouped.
    ...groupNamedIdeas([...CONFUCIANISM, 'Confucius (Kong Fuzi) (551 BC - 479 BC)'], [
      ['Virtue and Character|confucius', ['Filial Piety', 'Golden Rule (Shu)', 'Junzi', 'Ren']],
      ['Ritual and Government|confucius', ['Li', 'Rectification of Names', 'Rule by Virtue']],
    ]),
    ...groupNamedIdeas([...CONFUCIANISM, 'Mencius (Mengzi) (372 BC - 289 BC)'], [
      ['Human Nature|mencius', ['Child at the Well', 'Four Sprouts', 'Great Body and Small Body', 'Human Nature Is Good', 'Ox Mountain']],
      ['Moral Cultivation|mencius', ['Extension', 'Fish and Bear\'s Paw', 'Flood-like Qi', 'Graded Love']],
      ['Government|mencius', ['Constant Means, Constant Heart', 'Mandate of Heaven', 'Right of Revolution', 'Righteousness over Profit']],
    ]),
    ...groupNamedIdeas([...CONFUCIANISM, 'Xunzi (Xun Kuang) (3rd c BC)'], [
      ['Human Nature and Effort|xunzi', ['Human Nature Is Bad', 'Potter and Clay', 'The Man in the Street Can Become Yu', 'Warped Wood', 'Wei']],
      ['Heaven and the Mind|xunzi', ['Division of Heaven and Humans', 'Emptiness, Unity and Stillness', 'Heavenly Ruler', 'Obscuration']],
      ['Ritual and Rule|xunzi', ['Fen', 'Li|xunzi', 'Rectification of Names|xunzi', 'Rule of Man']],
    ]),
    ...groupNamedIdeas([...CONFUCIANISM, 'Dong Zhongshu (179 BC - 104 BC)'], [
      ['Heaven and Rule|dong-zhongshu', ['Heaven Does Not Change, Nor Does the Way', 'Tianren Ganying', 'Virtue Primary, Punishment Secondary', 'Zaiyi']],
      ['Human Nature and Bonds|dong-zhongshu', ['Five Constants', 'Rice and Grain', 'Three Bonds']],
      ['Confucius and the Classics|dong-zhongshu', ['Dismiss the Hundred Schools', 'Subtle Words and Great Meaning', 'Uncrowned King']],
    ]),
    ...groupNamedIdeas([...MOHISM, 'Mozi (Mo Di) (c. 470 BC - c. 391 BC)'], [
      ['Heaven and Standards|mozi', ['Fa', 'Fei Ming', 'Ming Gui', 'San Biao', 'Tian Zhi']],
      ['Care and War|mozi', ['Fei Gong', 'Jian Ai', 'Zhu']],
      ['Government and Thrift|mozi', ['Fei Yue', 'Jie Yong', 'Jie Zang', 'Shang Tong', 'Shang Xian']],
    ]),
    ...groupNamedIdeas([...SCHOOL_OF_NAMES, 'Hui Shi (c. 370 BC - c. 310 BC)'], [
      ['Logic and Scale|hui-shi', ['Great One', 'Great Sameness and Difference', 'Pi', 'Small One', 'Small Sameness and Difference']],
      ['Ethics|hui-shi', ['Fan Ai', 'One Body', 'Quarrel on a Snail\'s Horns', 'Wu Qing']],
    ]),
    ...groupNamedIdeas([...SCHOOL_OF_NAMES, 'Gongsun Long (c. 320 BC - c. 250 BC)'], [
      ['Paradoxes|gongsun-long', ['Chicken Has Three Legs', 'Separating Hard and White', 'White Horse Paradox', 'Zang Has Three Ears', 'Zhi Wu']],
      ['Names and Actualities|gongsun-long', ['Kuang Ju', 'Ming Shi', 'Yan Bing']],
    ]),
    ...groupNamedIdeas([...LEGALISM, 'Shang Yang (390 BC - 338 BC)'], [
      ['Law and Punishment|shang-yang', ['Bian Fa', 'Lianzuo', 'Xi Mu Li Xin', 'Yi Xing', 'Yi Xing Qu Xing']],
      ['Agriculture and War|shang-yang', ['Fu Guo Qiang Bing', 'Jun Gong Jue', 'Nong Zhan', 'Six Lice', 'Yi Zhan Qu Zhan']],
      ['Steering the People|shang-yang', ['Ming Li', 'Ruo Min']],
    ]),
    ...groupNamedIdeas([...LEGALISM, 'Hanfeizi (Han Fei) (280 BC - 233 BC)'], [
      ['Power and Position|han-fei', ['Bei Nei', 'Fa, Shu and Shi', 'Shi', 'Zhong Zhu']],
      ['Controlling Officials|han-fei', ['Er Bing', 'Shu', 'Xing Ming', 'Xu Jing']],
      ['Persuasion and Argument|han-fei', ['Mao Dun', 'Ni Lin', 'Shui Nan']],
      ['Society and the Past|han-fei', ['Ji Suan Zhi Xin', 'Shou Zhu Dai Tu', 'Wu Du', 'Yi Fa Wei Jiao']],
    ]),
  ],
  23: [
    // Li Si's named ideas, grouped like migration 22's.
    ...groupNamedIdeas([...LEGALISM, 'Li Si (280 BC - 208 BC)'], [
      ['Power and Position|li-si', ['Du Ze', 'Jun Xian', 'Shu Tong Wen', 'Yi Tian Xia Wei Zhi Gu']],
      ['Talent and Officials|li-si', ['Jian Zhu Ke Shu', 'Tai Shan Bu Rang Tu Rang']],
      ['Controlling Thought|li-si', ['Fen Shu', 'Yi Gu Fei Jin', 'Yi Li Wei Shi']],
      ['Ambition and Downfall|li-si', ['Gou Mo Da Yu Bei Jian', 'Huang Quan Zhi Tan', 'Li Si\'s Rats', 'Sha Qiu Zhi Mou', 'Wu Ji Ze Shuai']],
    ]),
  ],
  24: [
    // Thales's named ideas, grouped like migration 22's.
    ...groupNamedIdeas([...PRE_SOCRATIC, 'Milesian School/Ionian School (6th c BC)', 'Thales of Miletus (~624 BC - ~545 BC)'], [
      ['First Stuff|thales', ['Archê', 'Material Monism']],
      ['Soul in Nature|thales', ['All Things Are Full of Gods', 'Hylozoism', 'Panpsychism']],
      ['Inquiry and Knowledge|thales', ['Know Thyself', 'Methodological Naturalism', 'Predictivism', 'Thales\'s Theorem']],
    ]),
  ],
  25: [
    // Žižek's named ideas, grouped like migration 22's.
    ...groupNamedIdeas([...CONTINENTAL, 'Critical Theory (1920s-present)', 'Slavoj Žižek (1949-present)'], [
      ['Language and Lack|zizek', ['Constitutive Lack', 'Split Subject', 'The Real', 'The Symbolic']],
      ['Ideology and Fantasy|zizek', ['Antagonism', 'Objet Petit a', 'The Thing', 'Theft of Enjoyment']],
      ['Desire and Enjoyment|zizek', ['Desire Is the Desire of the Other', 'Jouissance', 'The Symptom']],
      ['Belief and Cynicism|zizek', ['Belief in Rituals', 'Cynical Ideology', 'Fetishistic Disavowal']],
      ['Liberation|zizek', ['The Big Other Doesn\'t Exist', 'Traversing the Fantasy']],
    ]),
  ],
  26: [
    // Anaximander's named ideas, stored the same way as migration 21's.
    ...addEachToEveryCopy([...PRE_SOCRATIC, 'Milesian School/Ionian School (6th c BC)', 'Anaximander of Miletus (610 BC - 546 BC)'], [
      'Apeiron',
      'Cosmic Justice',
      'Innumerable Worlds',
    ]),
  ],
  27: [
    // Anaximenes's named ideas, stored the same way as migration 26's.
    ...addEachToEveryCopy([...PRE_SOCRATIC, 'Milesian School/Ionian School (6th c BC)', 'Anaximenes of Miletus (545 BC)'], [
      'Air as Archê',
      'Rarefaction and Condensation',
    ]),
  ],
  28: [
    // Movie quotes corrected in the built-in map (verbatim lines from each film). The stored
    // built-in quote node is relabelled in place, so a movie keeps its quote child
    // instead of the stale-child prune dropping it.
    { rename: ['12 Angry Men', '"It\'s not easy to stand alone against the ridicule of others, but if you believe in something that\'s true, you have to stand for it."'], label: '"It\'s not easy to stand alone against the ridicule of others."' },
    { rename: ['The Lord of the Rings: The Return of the King', '"I am glad you are here with me. Here at the end of all things, Sam."'], label: '"I\'m glad to be with you, Samwise Gamgee, here at the end of all things."' },
    { rename: ['The Lord of the Rings: The Fellowship of the Ring', '"All we have to decide is what to do with the time that is given us."'], label: '"All we have to decide is what to do with the time that is given to us."' },
    { rename: ['Pulp Fiction', '"The path of the righteous man is beset on all sides by the inequities of the selfish and the tyranny of evil men."'], label: '"The path of the righteous man is beset on all sides by the iniquities of the selfish and the tyranny of evil men."' },
    { rename: ['The Good, the Bad and the Ugly', '"There are two kinds of people in the world, my friend: those with loaded guns and those who dig. You dig."'], label: '"You see in this world there\'s two kinds of people, my friend. Those with loaded guns and those who dig. You dig."' },
    { rename: ['Forrest Gump', '"Life is like a box of chocolates. You never know what you\'re gonna get."'], label: '"My Momma always said life was like a box of chocolates. You never know what you\'re gonna get."' },
    { rename: ['The Matrix', '"There is a difference between knowing the path and walking the path."'], label: '"There\'s a difference between knowing the path and walking the path."' },
    { rename: ["One Flew Over the Cuckoo's Nest", '"He\'s crazy, but he\'s brave enough to live his own life."'], label: '"But I tried, didn\'t I? Goddammit, at least I did that."' },
    { rename: ['Seven Samurai', '"We are poor, but we have each other—and that is enough."'], label: '"So. Again we are defeated. The farmers have won. Not us."' },
    { rename: ['The Green Mile', '"Sometimes the world ain\'t all bad, you know. Sometimes it\'s good."'], label: '"Mostly, I\'m tired of people being ugly to each other."' },
    { rename: ['City of God', '"In the City of God, if you run, the devil catches you; if you stay, the devil kills you."'], label: '"What should have been swift revenge turned into an all out war."' },
    { rename: ['Life Is Beautiful', '"The most wonderful thing in life is to be able to make someone else smile."'], label: '"Maybe it\'s only a dream! We\'re dreaming, Joshua."' },
    { rename: ['Terminator 2: Judgment Day', '"The future is not set. There is no fate but what we make for ourselves."'], label: '"The unknown future rolls toward us. I face it for the first time with a sense of hope, because if a machine, a Terminator, can learn the value of human life, maybe we can too."' },
    { rename: ['The Pianist', '"I don\'t want to survive. I want to live."'], label: '"Thank God, not me. He wants us to survive. Well, that\'s what we have to believe."' },
    { rename: ['Parasite', '"You know what kind of plan never fails? No plan at all."'], label: '"You know what kind of plan never fails? No plan. No plan at all."' },
    { rename: ['Grave of the Fireflies', '"Why did I have to survive when so many others died?"'], label: '"Why do fireflies have to die so soon?"' },
    { rename: ['Harakiri', '"A sword is not meant to kill a man; it is meant to uphold honor."'], label: '"After all, this thing we call samurai honor is ultimately nothing but a facade."' },
    { rename: ['American History X', '"Hatred is baggage. Life\'s too short to be pissed off all the time."'], label: '"Hate is baggage. Life\'s too short to be pissed off all the time."' },
    { rename: ['Spider-Man: Across the Spider-Verse', '"We\'re all the Spider-Man of our own story."'], label: '"Anyone can wear the mask. But how you wear it... that\'s what matters."' },
    { rename: ['The Intouchables', '"My real disability is not being in a wheel chair, it\'s having to be without her."'], label: '"My true disability is not having to be in a wheel chair. It\'s having to be without her."' },
    { rename: ['Once Upon a Time in the West', '"The railroad is coming... and there\'s nothing you can do to stop it."'], label: '"An ancient race. Other Mortons will be along, and they\'ll kill it off."' },
    { rename: ['Wall-E', '"I don\'t want to survive, I want to live!"'], label: '"I don\'t want to survive! I wanna live!"' },
    { rename: ['Memento', '"We all lie to ourselves to be happy."'], label: '"So you lie to yourself to be happy."' },
    { rename: ['Dune: Part Two', '"The world has made choices for us."'], label: '"You want to control people, you tell them a Messiah will come. Then they\'ll wait, for centuries."' },
    { rename: ['Raiders of the Lost Ark', '"It\'s a radio for speaking to God—and it\'s a transmitter, a radio for speaking to God!"'], label: '"It\'s a transmitter! It\'s a radio for speaking to God, and it\'s within my reach!"' },
  ],  29: [
    // Heraclitus's named ideas, grouped like migration 24's.
    ...groupNamedIdeas([...PRE_SOCRATIC, 'Milesian School/Ionian School (6th c BC)', 'Heraclitus of Ephesus (535 BC - 475 BC)'], [
      ['First Stuff|heraclitus', ['Ekpyrosis', 'Everliving Fire']],
      ['Order and Change|heraclitus', ['Hidden Harmony', 'Logos|heraclitus', 'Panta Rhei', 'Polemos', 'Unity of Opposites']],
      ['Knowledge and Character|heraclitus', ['Character Is Fate', 'Nature Loves to Hide', 'Polymathy']],
    ]),
  ],
  30: [
    // Archelaus's named ideas, stored directly like migration 27's.
    ...addEachToEveryCopy([...PRE_SOCRATIC, 'Milesian School/Ionian School (6th c BC)', 'Archelaus (~450 BC)'], [
      'Nomos vs. Physis',
      'Nous|archelaus',
      'Spontaneous Generation',
    ]),
  ],
  31: [
    // Diogenes of Apollonia's named ideas, stored directly like migration 30's.
    ...addEachToEveryCopy([...PRE_SOCRATIC, 'Milesian School/Ionian School (6th c BC)', 'Diogenes of Apollonia (~440 BC)'], [
      'Material Monism|diogenes',
      'Teleological Argument',
      'Pantheism',
    ]),
  ],
  32: [
    // History of Philosophy siblings put oldest to newest, matching the new
    // built-in order in App.jsx.
    {
      reorder: HISTORY_OF_PHILOSOPHY,
      labels: [
        'Early Africana Philosophy (c. 24th c BC - 19th c)',
        'Vedic Indian Philosophy (16th c BC - 6th c BC)',
        'Classical Chinese Philosophy (6th c BC - 3rd c BC)',
        'Ancient Western Philosophy (6th c BC - 5th c AD)',
        'Classical Indian Philosophy (6th c BC - 11th c AD)',
        'Imperial Chinese Philosophy (3rd c BC - 20th c AD)',
        'Jewish Philosophy (1st c - 21st c)',
        'Byzantine Philosophy (4th c - 15th c)',
        'Medieval Western Philosophy (5th c - 15th c)',
        'Korean Philosophy (7th c - 19th c)',
        'Golden Age Islamic Philosophy (8th c - 13th c)',
        'Medieval Indian Philosophy (8th c - 18th c)',
        'Classical and Medieval Japanese Philosophy (794 - 1603)',
        'Post-Classical Islamic Philosophy (13th c - 19th c)',
        'Western Renaissance Philosophy (15th c - 16th c)',
        'Latin American and Iberian Philosophy (16th c - 21st c)',
        'Early Modern Western Philosophy (17th c - 18th c)',
        'Edo Japanese Philosophy (1603 - 1868)',
        'Late Modern Western Philosophy (19th c)',
        'Modern Indian Philosophy (19th c - 21st c)',
        'Modern Japanese Philosophy (19th c - 21st c)',
        'Contemporary Western Philosophy (19th c - 21st c)',
        'Modern Chinese Philosophy (20th c - 21st c)',
        'Modern Islamic Philosophy (20th c - 21st c)',
        'Modern African Philosophy (20th c - 21st c)',
      ],
    },
    { reorder: PYTHAGOREAN, labels: ['Pythagoras of Samos (570 BC - 495 BC)', 'Philolaus (~470 BC - ~385 BC)'] },
    {
      reorder: THOMISM,
      labels: ['St. Thomas Aquinas (1225 - 1274)', 'Cardinal Cajetan (1469 - 1534)', 'Francisco Suárez (1548 - 1617)', 'Neo-Thomism (19th c - present)', 'Karl Rahner (1904 - 1984)'],
    },
    {
      reorder: LATE_MODERN,
      labels: [
        'Utilitarianism (18th c - present)',
        'German Idealism (1780\'s - 1840s)',
        'Pessimism (19th c)',
        'Positivism (1830s - 1900s)',
        'Anthropological Materialism (19th c)',
        'Transcendentalism (1830s-1860s)',
        'Anarchism (1840s - present)',
        'Existentialism (19th c - present)',
        'British Idealism (1860s - 1920s)',
        'Process and Life Philosophy (1880s - present)',
        'Depth Psychology/Analytical Psychology/Psychology of Religion (1880 - 1970)',
      ],
    },
  ],
  33: [
    // Philolaus's named ideas, stored directly like migration 30's.
    ...addEachToEveryCopy([...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Pythagorean School (6th - 5th c BC)', 'Philolaus (~470 BC - ~385 BC)'], [
      'Limiters and Unlimiteds',
      'Harmonia',
      'Central Fire',
      'Counter-Earth (Antichthon)',
      'Soul as Harmonia',
      'Soma Sema',
    ]),
  ],
  34: [
    // Category review. Philosophy of Language, Logic and Science move up from
    // Metaphilosophy to Philosophy; Arguments for God's Existence moves into the
    // new Philosophy of Religion; Aristotle's and Kant's theories go under
    // Virtue Ethics and Deontology; Philosophy of Law moves from Applied
    // Ethics to Political Philosophy, whose Libertarianism gets its own label;
    // Cosmology's physics topics move to Astronomy (its Big Bang merging into
    // The Big Bang); Languages splits into Language Families and Linguistics;
    // AI moves from Software Engineering to Computer Science; and the Middle
    // East Conflict's events are grouped into five eras.
    refileEach(METAPHILOSOPHY, ['Philosophy of Language', 'Philosophy of Logic', 'Philosophy of Science'], PHILOSOPHY),
    refileEach(METAPHYSICS, ['Arguments for God\'s Existence'], PHILOSOPHY_OF_RELIGION),
    { regroup: NORMATIVE_ETHICS, into: 'Virtue Ethics', labels: ['Aristotle\'s Virtue Ethics'] },
    { regroup: NORMATIVE_ETHICS, into: 'Deontology', labels: ['Kant\'s Deontology'] },
    refileEach(APPLIED_ETHICS, ['Philosophy of Law'], POLITICAL_PHILOSOPHY),
    { rename: [...POLITICAL_PHILOSOPHY, 'Libertarianism'], label: 'Libertarianism|political', dropSummaries: [METAPHYSICAL_LIBERTARIANISM_SUMMARY] },
    { remove: [...COSMOLOGY, 'Big Bang'], mergeInto: ASTRONOMY, as: 'The Big Bang' },
    refileEach(COSMOLOGY, ['Black Holes', 'Dark Matter'], ASTRONOMY),
    ...addEach(ASTRONOMY, ['Black Holes', 'Dark Matter']),
    {
      regroup: LANGUAGES,
      into: 'Language Families',
      labels: ['Indo-European Languages', 'Sino-Tibetan Languages', 'Afro-Asiatic Languages', 'Austronesian Languages', 'Altaic Languages'],
    },
    { regroup: LANGUAGES, into: 'Linguistics', labels: ['Grammar', 'Phonetics', 'Semantics'] },
    refileEach(SOFTWARE_ENGINEERING, ['Artificial Intelligence (AI)'], COMPUTER_SCIENCE),
    {
      regroup: MIDDLE_EAST_CONFLICT,
      into: 'Founding of Israel (1945 - 1949)',
      labels: [
        'Arab League Creation (1945)',
        'Aliyahs (1945 - present)',
        'Jewish Insurgency (1945 - 1948)',
        'UN Partition Plan for Palestine (1947)',
        'Civil War in Mandatory Palestine (1947 - 1948)',
        '1948 Arab-Israeli War (1948 - 1949)',
        'State of Israel (1948 - present)',
      ],
    },
    {
      regroup: MIDDLE_EAST_CONFLICT,
      into: 'Arab-Israeli Wars (1950 - 1978)',
      labels: [
        'Jordan Annexes the West Bank (1950)',
        'Palestinian Fedayeen Attacks (1951 - 1982)',
        'First Sudanese Civil War (1955 - 1972)',
        'Suez Crisis (1956 - 1957)',
        'Palestine Liberation Organization (1964)',
        'Six-Day War (1967)',
        'Yom Kippur War (1973)',
        'Israeli Election of 1977',
        'Camp David Accords (1978)',
        'First Israeli Invasion of Lebanon (1978)',
      ],
    },
    {
      regroup: MIDDLE_EAST_CONFLICT,
      into: 'Revolution and Rival Blocs (1979 - 1990)',
      labels: [
        'Iranian Revolution (1979)',
        'Egypt-Israel Peace Treaty (1979)',
        'Soviet-Afghan War (1979 - 1989)',
        'Iran\'s Axis of Resistance (1979 - present)',
        'Saudi Arabia\'s Sunni Network (1979 - present)',
        'Pakistan\'s Deobandi Network (1980 - present)',
        'Iran-Iraq War (1980 - 1988)',
        'Second Israeli Invasion of Lebanon (1982)',
        'Second Sudanese Civil War (1983 - 2005)',
        'South Lebanon Conflict (1985 - 2000)',
        'Palestinian Intifadas (1987 - 2005)',
        'Non-State Extremist Groups (1988 - present)',
        'First Gulf War (1990 - 1991)',
      ],
    },
    {
      regroup: MIDDLE_EAST_CONFLICT,
      into: 'Peace Process and War on Terror (1991 - 2009)',
      labels: [
        'Somali Civil War (1991 - present)',
        'Oslo Accords (1993)',
        'Israel-Jordan Peace Treaty (1994)',
        'Clean Break Report (1996)',
        'Turkey\'s Sunni Network (2002 - present)',
        'U.S. War on Terror (2001 - 2021)',
        'Libya Abandons WMDs (2003)',
        'War in Darfur (2003 - 2020)',
        'Second Lebanon War (2006)',
      ],
    },
    {
      regroup: MIDDLE_EAST_CONFLICT,
      into: 'Arab Spring to the Gaza War (2010 - present)',
      labels: [
        'Arab Spring (2010 - 2012)',
        'Second Libyan Civil War (2014 - 2020)',
        'Yemeni Civil War (2014 - present)',
        'JCPOA (2015)',
        'JCPOA Withdrawal (2018)',
        'Assassination of Qassem Soleimani (2020)',
        'Abraham Accords (2020)',
        'Third Sudanese Civil War (2023 - present)',
        'Gaza War (2023 - present)',
      ],
    },
    // New categories, under parents whose built-in children are stored.
    ...addEach(PHILOSOPHY, ['Philosophy of Language', 'Philosophy of Logic', 'Philosophy of Religion', 'Philosophy of Science']),
    ...addEach(POLITICAL_PHILOSOPHY, [
      'Philosophy of Law',
      'Statecraft',
      'Political Legitimacy',
      'Meritocracy',
      'Social Order',
      'Political Economy',
      'Philosophy of Race',
      'Ideology',
    ]),
    ...addEach(PHILOSOPHY_OF_RELIGION, ['Nature of God', 'Divine Providence', 'Afterlife and Rebirth']),
    ...addEach(NORMATIVE_ETHICS, ['Virtue Ethics', 'Deontology', 'Partiality and Impartiality', 'The Good Life']),
    ...addEach([...NORMATIVE_ETHICS, 'Virtue Ethics'], ['Moral Cultivation']),
    ...addEach(METAETHICS, ['Divine Command Theory']),
    ...addEach(ETHICS, ['Moral Psychology']),
    ...addEach([...ETHICS, 'Moral Psychology'], ['Human Nature']),
    ...addEach(APPLIED_ETHICS, ['Just War Theory']),
    ...addEach(PHILOSOPHY_OF_LAW, ['Rule of Law', 'Punishment']),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many'], ['Monism']),
    ...addEach(ONTOLOGY, ['Process and Change']),
    ...addEach(PHILOSOPHY_OF_MIND, ['Desire and Fantasy']),
    ...addEach(EPISTEMOLOGY, ['Intellectual Virtues and Vices']),
    ...addEach(PHILOSOPHY_OF_LANGUAGE, ['Names and Reference', 'Limits of Language', 'Meaning and Interpretation', 'Rhetoric and Persuasion']),
    ...addEach([...PHILOSOPHY, 'Philosophy of Logic'], ['Paradoxes']),
    ...addEach(AESTHETICS, ['Philosophy of Music']),
    // Each philosopher's named ideas, also listed under their categories.
    ...addEach([...NORMATIVE_ETHICS, 'Virtue Ethics'], [
      'Filial Piety',
      'Junzi',
      'Ren',
      'Four Sprouts',
      'Fish and Bear\'s Paw',
      'Righteousness over Profit',
      'Five Constants',
      'Character Is Fate',
    ]),
    ...addEach([...NORMATIVE_ETHICS, 'Virtue Ethics', 'Moral Cultivation'], [
      'Li',
      'Ox Mountain',
      'Extension',
      'Flood-like Qi',
      'Potter and Clay',
      'The Man in the Street Can Become Yu',
      'Warped Wood',
      'Wei',
      'Li|xunzi',
      'Rice and Grain',
    ]),
    ...addEach([...NORMATIVE_ETHICS, 'Deontology'], ['Golden Rule (Shu)']),
    ...addEach([...NORMATIVE_ETHICS, 'Consequentialism'], ['Jian Ai', 'Fei Yue', 'Jie Yong', 'Jie Zang']),
    ...addEach([...NORMATIVE_ETHICS, 'Partiality and Impartiality'], ['Extension', 'Graded Love', 'Jian Ai', 'Fan Ai']),
    ...addEach([...NORMATIVE_ETHICS, 'The Good Life'], [
      'Wu Wei',
      'Ziran',
      'Usefulness of the Useless',
      'Gou Mo Da Yu Bei Jian',
      'Huang Quan Zhi Tan',
      'Li Si\'s Rats',
      'Wu Ji Ze Shuai',
      'Know Thyself',
    ]),
    ...addEach([...ETHICS, 'Moral Psychology', 'Human Nature'], [
      'Child at the Well',
      'Four Sprouts',
      'Great Body and Small Body',
      'Human Nature Is Good',
      'Ox Mountain',
      'Human Nature Is Bad',
      'Potter and Clay',
      'Warped Wood',
      'Rice and Grain',
      'Ming Li',
      'Ji Suan Zhi Xin',
    ]),
    ...addEach([...ETHICS, 'Moral Psychology'], ['Wu Qing']),
    ...addEach([...METAETHICS, 'Divine Command Theory'], ['Fa', 'Tian Zhi']),
    ...addEach([...METAETHICS, 'Moral Realism'], ['Ma\'at', 'Heaven Does Not Change, Nor Does the Way']),
    ...addEach([...METAETHICS, 'Moral Relativism'], ['Perspectivism (Qiwulun)', 'Nomos vs. Physis']),
    ...addEach([...APPLIED_ETHICS, 'Just War Theory'], ['Fei Gong', 'Zhu', 'Quarrel on a Snail\'s Horns', 'Yan Bing', 'Yi Zhan Qu Zhan']),
    ...addEach([...APPLIED_ETHICS, 'Environmental Ethics'], ['Fan Ai', 'One Body']),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Statecraft'], [
      'Righteousness over Profit',
      'Fu Guo Qiang Bing',
      'Ming Li',
      'Bei Nei',
      'Fa, Shu and Shi',
      'Shi',
      'Er Bing',
      'Shu',
      'Xing Ming',
      'Xu Jing',
      'Shou Zhu Dai Tu',
      'Jun Xian',
      'Shu Tong Wen',
      'Yi Tian Xia Wei Zhi Gu',
    ]),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Political Legitimacy'], [
      'Mandate of Heaven',
      'Right of Revolution',
      'Tianren Ganying',
      'Zaiyi',
      'Uncrowned King',
      'Zhu',
    ]),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Authoritarianism'], [
      'Dismiss the Hundred Schools',
      'Shang Tong',
      'Six Lice',
      'Ruo Min',
      'Wu Du',
      'Yi Fa Wei Jiao',
      'Du Ze',
      'Fen Shu',
      'Yi Gu Fei Jin',
      'Yi Li Wei Shi',
    ]),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Meritocracy'], ['Talented Tenth', 'Shang Xian', 'Jun Gong Jue', 'Jian Zhu Ke Shu', 'Tai Shan Bu Rang Tu Rang']),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Social Order'], ['Filial Piety', 'Li', 'Rectification of Names', 'Fen', 'Li|xunzi', 'Three Bonds', 'Shang Tong']),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Political Economy'], [
      'Psychological Wage',
      'Constant Means, Constant Heart',
      'Fen',
      'Jie Yong',
      'Jie Zang',
      'Fu Guo Qiang Bing',
      'Nong Zhan',
      'Six Lice',
      'Wu Du',
    ]),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Philosophy of Race'], [
      'Composite Nationality',
      'Double Consciousness',
      'Psychological Wage',
      'Talented Tenth',
      'Theft of Enjoyment',
    ]),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Ideology'], ['Antagonism', 'Theft of Enjoyment', 'Belief in Rituals', 'Cynical Ideology', 'Fetishistic Disavowal']),
    ...addEach([...PHILOSOPHY_OF_LAW, 'Rule of Law'], [
      'Rule by Virtue',
      'Rule of Man',
      'Bian Fa',
      'Xi Mu Li Xin',
      'Fa, Shu and Shi',
      'Zhong Zhu',
      'Yi Fa Wei Jiao',
      'Nomos vs. Physis',
    ]),
    ...addEach([...PHILOSOPHY_OF_LAW, 'Punishment'], [
      'Virtue Primary, Punishment Secondary',
      'Lianzuo',
      'Yi Xing',
      'Yi Xing Qu Xing',
      'Er Bing',
      'Du Ze',
      'Yi Gu Fei Jin',
    ]),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many', 'Monism'], [
      'Atman-Brahman Identity',
      'Dao',
      'One Body',
      'Archê',
      'Material Monism',
      'Apeiron',
      'Air as Archê',
      'Rarefaction and Condensation',
      'Everliving Fire',
      'Material Monism|diogenes',
    ]),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many'], [
      'Great One',
      'Great Sameness and Difference',
      'Small One',
      'Small Sameness and Difference',
      'Hidden Harmony',
      'Unity of Opposites',
      'Limiters and Unlimiteds',
      'Harmonia',
    ]),
    ...addEach([...ONTOLOGY, 'Process and Change'], ['Rarefaction and Condensation', 'Everliving Fire', 'Logos|heraclitus', 'Panta Rhei', 'Polemos']),
    ...addEach(COSMOLOGY, ['Cosmic Justice', 'Ekpyrosis']),
    ...addEach([...COSMOLOGY, 'Origin of Universe'], ['Apeiron', 'Spontaneous Generation']),
    ...addEach([...COSMOLOGY, 'Structure of Universe'], ['Central Fire', 'Counter-Earth (Antichthon)']),
    ...addEach([...COSMOLOGY, 'Multiverse'], ['Innumerable Worlds']),
    ...addEach([...METAPHYSICS, 'Free Will vs. Determinism'], ['Fei Ming', 'Character Is Fate']),
    ...addEach([...PHILOSOPHY_OF_MIND, 'Personal Identity'], [
      'Double Consciousness',
      'Atman',
      'Atman-Brahman Identity',
      'Neti Neti',
      'Butterfly Dream',
      'Constitutive Lack',
      'Split Subject',
    ]),
    ...addEach([...PHILOSOPHY_OF_MIND, 'The Mind-Body Problem'], [
      'Great Body and Small Body',
      'Heavenly Ruler',
      'All Things Are Full of Gods',
      'Hylozoism',
      'Panpsychism',
      'Nous|archelaus',
      'Soul as Harmonia',
    ]),
    ...addEach([...PHILOSOPHY_OF_MIND, 'The Mind-Body Problem', 'Dualism'], ['Impassivity of the Mind', 'Soma Sema']),
    ...addEach([...PHILOSOPHY_OF_MIND, 'Desire and Fantasy'], [
      'Constitutive Lack',
      'Objet Petit a',
      'The Thing',
      'Desire Is the Desire of the Other',
      'Jouissance',
      'The Symptom',
      'Traversing the Fantasy',
    ]),
    ...addEach([...PHILOSOPHY_OF_RELIGION, 'Arguments for God\'s Existence'], ['Teleological Argument']),
    ...addEach([...PHILOSOPHY_OF_RELIGION, 'Nature of God'], ['All Things Are Full of Gods', 'Pantheism']),
    ...addEach([...PHILOSOPHY_OF_RELIGION, 'Divine Providence'], [
      'Mandate of Heaven',
      'Division of Heaven and Humans',
      'Tianren Ganying',
      'Zaiyi',
      'Ming Gui',
      'Tian Zhi',
    ]),
    ...addEach([...PHILOSOPHY_OF_RELIGION, 'Afterlife and Rebirth'], ['Atman', 'Karma', 'Soma Sema']),
    ...addEach([...EPISTEMOLOGY, 'The Nature of Knowledge', 'Skepticism'], ['Butterfly Dream', 'Happy Fish Debate', 'Nature Loves to Hide']),
    ...addEach([...EPISTEMOLOGY, 'Sources of Knowledge', 'Perception'], ['Separating Hard and White']),
    ...addEach([...EPISTEMOLOGY, 'The Nature of Knowledge', 'The Justified True Belief Account of Knowledge', 'Skill Knowledge'], ['Cook Ding']),
    ...addEach([...EPISTEMOLOGY, 'The Nature of Knowledge', 'Truth', 'Pragmatism'], ['San Biao']),
    ...addEach([...EPISTEMOLOGY, 'The Nature of Knowledge', 'Truth', 'Relativism'], ['Perspectivism (Qiwulun)']),
    ...addEach([...EPISTEMOLOGY, 'The Nature of Knowledge', 'Belief'], ['Belief in Rituals', 'Fetishistic Disavowal']),
    ...addEach([...EPISTEMOLOGY, 'Intellectual Virtues and Vices'], ['Emptiness, Unity and Stillness', 'Obscuration', 'Know Thyself', 'Polymathy']),
    ...addEach([...PHILOSOPHY_OF_LANGUAGE, 'Names and Reference'], [
      'Rectification of Names',
      'Rectification of Names|xunzi',
      'White Horse Paradox',
      'Zhi Wu',
      'Kuang Ju',
      'Ming Shi',
    ]),
    ...addEach([...PHILOSOPHY_OF_LANGUAGE, 'Limits of Language'], ['Neti Neti', 'Dao', 'Cook Ding', 'The Real']),
    ...addEach([...PHILOSOPHY_OF_LANGUAGE, 'Meaning and Interpretation'], ['Subtle Words and Great Meaning', 'The Symbolic', 'The Big Other Doesn\'t Exist']),
    ...addEach([...PHILOSOPHY_OF_LANGUAGE, 'Rhetoric and Persuasion'], ['Pi', 'Ni Lin', 'Shui Nan']),
    ...addEach([...PHILOSOPHY, 'Philosophy of Logic', 'Paradoxes'], [
      'Great Sameness and Difference',
      'Small Sameness and Difference',
      'Chicken Has Three Legs',
      'Separating Hard and White',
      'White Horse Paradox',
      'Zang Has Three Ears',
      'Zhi Wu',
      'Mao Dun',
    ]),
    ...addEach([...PHILOSOPHY, 'Philosophy of Science'], ['Methodological Naturalism', 'Predictivism']),
    ...addEach([...AESTHETICS, 'Philosophy of Music'], ['Fei Yue', 'Harmonia']),
    ...addEach([...AESTHETICS, 'Sublime'], ['Objet Petit a', 'The Thing']),
  ],
  35: [
    // Pythagoras's named ideas, grouped like migration 29's, and cross-listed
    // under their Philosophy categories like migration 34's.
    ...groupNamedIdeas([...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Pythagorean School (6th - 5th c BC)', 'Pythagoras of Samos (570 BC - 495 BC)'], [
      ['Number and Harmony|pythagoras', ['All is Number', 'Harmony of the Spheres', 'Pythagorean Theorem', 'Table of Opposites', 'Tetractys']],
      ['Soul and Recurrence|pythagoras', ['Eternal Recurrence', 'Metempsychosis']],
      ['Way of Life|pythagoras', ['Acusmata', 'Echemythia', 'Friends Have All Things in Common', 'Ipse Dixit', 'Pythagorean Diet', 'Pythagorean Way of Life']],
    ]),
    ...addEach(PHILOSOPHY, ['Philosophy of Mathematics']),
    ...addEach(APPLIED_ETHICS, ['Animal Ethics']),
    ...addEach([...PHILOSOPHY, 'Philosophy of Mathematics'], ['All is Number', 'Tetractys']),
    ...addEach([...APPLIED_ETHICS, 'Animal Ethics'], ['Pythagorean Diet']),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many', 'Monism'], ['All is Number']),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many'], ['Table of Opposites']),
    ...addEach([...AESTHETICS, 'Philosophy of Music'], ['Tetractys', 'Harmony of the Spheres']),
    ...addEach([...COSMOLOGY, 'Structure of Universe'], ['Harmony of the Spheres']),
    ...addEach(COSMOLOGY, ['Eternal Recurrence']),
    ...addEach([...METAPHYSICS, 'Time'], ['Eternal Recurrence']),
    ...addEach([...PHILOSOPHY_OF_RELIGION, 'Afterlife and Rebirth'], ['Metempsychosis']),
    ...addEach([...PHILOSOPHY_OF_MIND, 'The Mind-Body Problem', 'Dualism'], ['Metempsychosis']),
    ...addEach([...NORMATIVE_ETHICS, 'The Good Life'], ['Acusmata', 'Pythagorean Way of Life']),
    ...addEach([...METAETHICS, 'Divine Command Theory'], ['Acusmata']),
    ...addEach([...EPISTEMOLOGY, 'Sources of Knowledge', 'Testimony'], ['Ipse Dixit']),
    ...addEach([...EPISTEMOLOGY, 'Intellectual Virtues and Vices'], ['Echemythia']),
    ...addEach([...POLITICAL_PHILOSOPHY, 'Political Economy'], ['Friends Have All Things in Common']),
  ],
  36: [
    // Game Theory joins Mathematics.
    ...addEach(MATHEMATICS, ['Game Theory']),
  ],
  37: [
    // Xenophanes's named ideas, stored directly like migration 33's, and
    // cross-listed under their Philosophy categories like migration 34's.
    ...addEachToEveryCopy([...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Xenophanes (~565 BC - 478 BC)'], [
      'Idea of Progress',
      "Xenophanes' Critique of Anthropomorphism",
      'One Greatest God',
      "Xenophanes' Skepticism",
    ]),
    ...addEach([...PHILOSOPHY_OF_RELIGION, 'Nature of God'], ["Xenophanes' Critique of Anthropomorphism", 'One Greatest God']),
    ...addEach([...EPISTEMOLOGY, 'The Nature of Knowledge', 'Skepticism'], ["Xenophanes' Skepticism"]),
    ...addEach([...PHILOSOPHY, 'Philosophy of Science'], ['Idea of Progress']),
  ],
  38: [
    // Parmenides's named ideas, stored directly like migration 37's, and
    // cross-listed under their Philosophy categories like migration 34's.
    ...addEachToEveryCopy([...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Eleatic School (5th c BC)', 'Parmenides of Elea (515 BC)'], [
      'Identity of Thinking and Being',
      'Ex Nihilo Nihil Fit',
      'Parmenidean Monism',
      'Way of Truth',
      'Way of Opinion',
      'Parmenidean Sphere',
    ]),
    ...addEach([...ONTOLOGY, 'Being'], ['Identity of Thinking and Being', 'Parmenidean Sphere']),
    ...addEach([...METAPHYSICS, 'Causality'], ['Ex Nihilo Nihil Fit']),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many', 'Monism'], ['Parmenidean Monism']),
    ...addEach([...EPISTEMOLOGY, 'Sources of Knowledge', 'Rationalism'], ['Way of Truth']),
    ...addEach([...EPISTEMOLOGY, 'The Nature of Knowledge', 'Belief'], ['Way of Opinion']),
  ],
  39: [
    // Zeno's named ideas, grouped like migration 35's, and cross-listed under
    // their Philosophy categories like migration 34's.
    ...groupNamedIdeas([...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Eleatic School (5th c BC)', 'Zeno of Elea (495 BC - 430 BC)'], [
      ['Motion|zeno', ['Achilles and the Tortoise', 'Arrow Paradox', 'Dichotomy Paradox', 'Stadium Paradox']],
      ['Many Things|zeno', ['Millet Seed Paradox', 'Paradox of Place', 'Paradoxes of Plurality', "Zeno's Paradoxes"]],
    ]),
    ...addEach(METAPHYSICS, ['Space']),
    ...addEach([...PHILOSOPHY, 'Philosophy of Logic', 'Paradoxes'], ["Zeno's Paradoxes", 'Dichotomy Paradox', 'Achilles and the Tortoise', 'Arrow Paradox', 'Stadium Paradox', 'Paradoxes of Plurality', 'Paradox of Place', 'Millet Seed Paradox']),
    ...addEach([...ONTOLOGY, 'Process and Change'], ["Zeno's Paradoxes", 'Dichotomy Paradox', 'Achilles and the Tortoise', 'Arrow Paradox', 'Stadium Paradox']),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many'], ['Paradoxes of Plurality']),
    ...addEach([...METAPHYSICS, 'Space'], ['Paradox of Place']),
    ...addEach([...EPISTEMOLOGY, 'Sources of Knowledge', 'Perception'], ['Millet Seed Paradox']),
  ],
  40: [
    // America (1789 - 1945), home of the American Civil War, joins the Late
    // Modern Period; its subtree and the new child of the Algerian War of
    // Independence appear when those nodes are expanded.
    ...addEach(['Late Modern Period (1789 - 1945)'], ['America (1789 - 1945)']),
  ],
  41: [
    // Jung's archetypes get their own branch under Jung's Analytical
    // Psychology: the Archetypes of Orientation (the Self, Persona, Shadow,
    // Anima/Animus) and his archetypal figures. A stored Shadow Aspect moves
    // into the Archetypes of Orientation with its id, notes and children, and
    // the levels above it and its new siblings are stored as expanding would.
    refileEach(JUNG_ANALYTICAL_PSYCHOLOGY, ['Shadow Aspect'], [...JUNG_ANALYTICAL_PSYCHOLOGY, 'Jungian Archetypes|Analytical Psychology', 'The Archetypes of Orientation']),
  ],
  42: [
    // The Mossad Killed Kennedy theory returns under Alternate Theories, laid
    // out as means, motive, opportunity and evidence. Alternate Theories was
    // stored empty, so the theory is added there even with nothing stored
    // under it; its subtree appears when it is expanded. The new homes of
    // the Strategic Services Unit, Central Intelligence Group and NUMEC
    // Affair join their stored parents.
    ...addEachToEveryCopy(['Assassination of President John F. Kennedy (1963)', 'Alternate Theories'], ['Mossad Killed Kennedy']),
    ...addEach(['Contemporary Period (1945 - present)', 'Post-World War II Era (1945 - 1947)'], ['Strategic Services Unit (1945 - 1946)', 'Central Intelligence Group (1946 - 1947)']),
    ...addEach(['America during the Cold War Era (1947 - 1991)', "American Concerns over Israel's Nuclear Program (1960 - 1991)"], ['NUMEC Affair (1965)']),
  ],
  43: [
    // Food Forestry joins Agriculture, which had no built-in children and is
    // stored empty, so it is added even with nothing stored under it; its
    // subtree appears when it is expanded. The owner's own Food Forest node
    // under Personal is never touched.
    ...addEachToEveryCopy(['Applied Sciences', 'Agriculture'], ['Food Forestry']),
  ],
  46: [
    // Anaxagoras's named ideas, grouped like migration 39's, and cross-listed
    // under their Philosophy categories like migration 34's.
    ...groupNamedIdeas([...PRE_SOCRATIC, 'Pluralists (5th c BC)', 'Anaxagoras of Clazomenae (500 BC - 428 BC)'], [
      ['Stuffs and Mixture|anaxagoras', ['Homoeomeries', 'Infinite Divisibility', 'No Becoming', 'Predominance', 'Universal Mixture']],
      ['Mind and Appearance|anaxagoras', ['Nous|anaxagoras', 'Opsis Adelon']],
    ]),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many'], ['Homoeomeries', 'Universal Mixture']),
    ...addEach([...ONTOLOGY, 'Process and Change'], ['No Becoming']),
    ...addEach([...ONTOLOGY, 'Existence vs. Essence', 'Essence'], ['Predominance']),
    ...addEach([...METAPHYSICS, 'Space'], ['Infinite Divisibility']),
    ...addEach([...PHILOSOPHY_OF_MIND, 'The Mind-Body Problem'], ['Nous|anaxagoras']),
    ...addEach([...EPISTEMOLOGY, 'Sources of Knowledge', 'Perception'], ['Opsis Adelon']),
  ],
  45: [
    // Melissus's named ideas, stored directly like migration 38's, and
    // cross-listed under their Philosophy categories like migration 34's.
    ...addEachToEveryCopy([...PRE_SOCRATIC, 'Italian School (6th c BC - 5th c BC)', 'Eleatic School (5th c BC)', 'Melissus of Samos (~440 BC)'], [
      "Melissus's Infinite One",
      "Melissus's Argument Against the Void",
      "Melissus's Argument Against the Senses",
    ]),
    ...addEach([...ONTOLOGY, 'The Problem of the One and the Many', 'Monism'], ["Melissus's Infinite One"]),
    ...addEach([...METAPHYSICS, 'Space'], ["Melissus's Argument Against the Void"]),
    ...addEach([...EPISTEMOLOGY, 'Sources of Knowledge', 'Perception'], ["Melissus's Argument Against the Senses"]),
  ],
  44: [
    // The Music Theory branch fills in what The Science of Music (Van Wert,
    // 2024) teaches: naming chords, the every-chord lookup, the Murder
    // Investigation method, time signatures, notation, scale-building rules
    // and the fifth major-scale 9th chord. Each is added under a stored copy
    // of its parent; Swing/Shuffle appears when Time Signatures is expanded.
    ...addEach(['Music', 'Music Theory'], ['Notation']),
    ...addEach(['Diatonic Scale (7 notes)', 'Major Scale'], ['Scale-Building Rules']),
    ...addEach(['Major Scale', 'Scale 9th Chords'], ['Dominant 9th (Scale)']),
    ...addEach(['Music Theory', 'Chords/Chord Progressions'], ['Naming Chords', 'Every Chord in Music']),
    ...addEach(['Chords/Chord Progressions', 'Chord Progressions'], ['Murder Investigation Method']),
    ...addEach(['Music Theory', 'Rhythm'], ['Time Signatures']),
  ],
}

// Each entry rewrites a stored summary on a node with `label` only while it
// still reads exactly `from`, so a summary the owner edited is left alone.
// Change the built-in summary in App.jsx to `to` in the same change.
export const SUMMARY_MIGRATIONS_BY_VERSION = {
  4: [
    {
      label: 'Memory Tricks',
      from: 'Mnemonics for the V of each key: Car→Gas, Data→Analysis, Eyes→Blink, Fire→Coal, Garden→Dirt, Artist→Easel, Bitch→Fuck.',
      to: 'Mnemonics for the V of each key: Car→Gas, Data→Analysis, Eyes→Blink, Fire→Coal, Garden→Dirt, Artist→Easel, Bitch→Fuck (sharp!).',
    },
  ],
  5: [
    {
      label: 'Pharmacology|DMT',
      from: 'The mechanisms by which DMT produces its effects, hypothesized to involve ordering of neuronal microtubules.',
      to: 'Acts mainly as a serotonin 5-HT2A receptor agonist (also sigma-1 and trace-amine receptors). Speculative hypotheses also propose effects on neuronal microtubule order.',
    },
    {
      label: 'Pharmacology|5-MeO-DMT',
      from: 'The hypothesized mechanism of 5-MeO-DMT involving a scrambling of liquid crystal order in neuronal microtubules.',
      to: 'Acts mainly on serotonin 5-HT1A receptors, with 5-HT2A activity. A speculative hypothesis proposes it scrambles microtubule liquid-crystal order.',
    },
    {
      label: 'Results|PANAS',
      from: 'The four PANAS profile archetypes defined by combinations of high/low positive and negative affect scores.',
      to: 'Archer & Garcia\'s four affective profiles, built from PANAS\'s two scores: high or low positive affect (PA) combined with high or low negative affect (NA).',
    },
    {
      label: 'Combinations|Jungian',
      from: 'Jungian archetypes that emerge from the interaction or blending of two or more core archetypal patterns.',
      to: 'My own combinations of two or more archetypes, blended into one pattern.',
    },
    {
      label: 'Combinations of Combinations',
      from: 'Higher-order Jungian archetypes that emerge from combining already-blended archetypal patterns.',
      to: 'My own higher-order combinations, built by combining archetypes that are already blends.',
    },
  ],
  6: [
    {
      label: 'Operation Northwoods (1962)',
      from: 'A March 1962 proposed CIA plan to stage false-flag attacks and blame them on Cuba to justify a U.S. military invasion, rejected by President Kennedy.',
      to: 'A March 1962 Joint Chiefs of Staff proposal, part of the Operation Mongoose anti-Castro planning, to stage false-flag attacks and blame them on Cuba to justify a U.S. invasion; rejected by the Kennedy administration.',
    },
  ],
  9: [
    {
      label: 'Data Types',
      from: 'The set of value types (fixed-size, stack-stored) and reference types (dynamic, heap-stored) available in Solidity for representing and organizing contract data.',
      to: 'Solidity\'s value types, copied whenever they are assigned or passed, and reference types (arrays, structs, mappings), which refer to data in storage, memory or calldata.',
    },
    {
      label: 'Value Types/Static Types/Fixed-Size Data Types',
      from: 'Types whose size is known and fixed at compile time, stored directly on the stack — includes booleans, integers, addresses, and fixed-size byte arrays.',
      to: 'Types whose size is fixed at compile time and whose values are copied whenever they are assigned or passed — includes booleans, integers, addresses, and fixed-size byte arrays.',
    },
    {
      label: 'Primitive/Value',
      from: 'Immutable value types stored on the stack: Number, BigInt, String, Boolean, Undefined, Null, Symbol.',
      to: 'Immutable values that are not objects and are copied and compared by value: Number, BigInt, String, Boolean, Undefined, Null, Symbol.',
    },
    {
      label: 'Chaining Operator|JSX',
      from: 'The optional chaining operator in JSX — safely accesses a property, returning null or undefined instead of throwing an error.',
      to: 'The optional chaining operator ?. (plain JavaScript since ES2020, so it also works in JSX): a?.b returns undefined instead of throwing if a is null or undefined.',
    },
    {
      label: 'keccak256',
      from: 'A cryptographic hash function native to the EVM that generates a unique 256-bit hash of its input; input must be ABI-encoded first using abi.encodePacked(), e.g. keccak256(abi.encodePacked("x")).',
      to: KECCAK256_SUMMARY,
    },
    {
      label: 'keccak256',
      from: 'A cryptographic hash function native to the EVM that generates a unique 256-bit hash of its input; input must be ABI-encoded first using abi.encodePacked()',
      to: KECCAK256_SUMMARY,
    },
    {
      label: 'Methods',
      from: 'Functions defined within a contract that interact with its state variables, distinguished from pure/view functions by their ability to modify on-chain state.',
      to: 'Solidity has no separate method kind: a "method" is a function called on a value with dot syntax, such as array.push(x) or a library function attached with using A for B.',
    },
    {
      label: 'Modules|py-packages',
      from: 'See: Types/Data Types → Modules',
      to: 'A single .py file whose definitions can be imported; a package is a directory of modules.',
    },
    {
      label: 'Bash',
      from: 'The Bourne-Again SHell — a popular command-line interpreter and scripting language, the default shell on most Linux distributions and macOS, enabling users to interact with the OS by typing commands.',
      to: 'The Bourne-Again SHell — a popular command-line interpreter and scripting language, the default shell on most Linux distributions (and on macOS until Catalina switched to zsh in 2019), enabling users to interact with the OS by typing commands.',
    },
    {
      label: 'Uncles',
      from: 'Valid but non-canonical blocks that narrowly lost the race to be included in the main chain, rewarded by Ethereum to reduce centralization pressure caused by its fast ~17-second block times.',
      to: 'Under proof-of-work Ethereum (before The Merge, September 2022): valid but non-canonical blocks that narrowly lost the race to be included in the main chain, rewarded to reduce centralization pressure from its fast ~13-second block times. Proof-of-stake Ethereum has no uncles.',
    },
    {
      label: 'Ethash (PoW)',
      from: 'Ethereum\'s original memory-hard, ASIC-resistant proof-of-work mining algorithm, designed to favor GPU miners over centralized mining farms by requiring large amounts of memory.',
      to: 'Ethereum\'s original memory-hard, ASIC-resistant proof-of-work mining algorithm, designed to favor GPU miners over centralized mining farms by requiring large amounts of memory. Retired at The Merge (September 2022), when Ethereum moved to proof-of-stake.',
    },
  ],
  10: [
    {
      label: 'Slavoj Žižek (1949-present)',
      from: 'Applies Lacanian psychoanalysis, Hegelian philosophy, and Marxist critique to analyze contemporary culture and ideology, revealing underlying contradictions.',
      to: 'Because we enter the Symbolic order of language, the subject is split, haunted by a constitutive lack and the unsayable Real. Society is split too, by antagonism, and ultimately class struggle. To cover these gaps, fantasy and ideology sublimate ordinary things into sublime objects, objet petit a, raised to the dignity of the Thing, or into scapegoats blamed for stealing our wholeness. Desire is the desire of the Other, and it desires its own continuation, so we enjoy the endless chase, a painful jouissance that gets bound up in our symptoms. Through fetishistic disavowal, "I know very well, but all the same", cynical irony becomes the alibi for going along with it, since belief lives in our rituals, not our heads. Liberation isn\'t filling the hole but traversing the fantasy: accepting that the Big Other doesn\'t exist and the lack is permanent.',
    },
  ],
  44: [
    {
      label: 'Music Theory',
      from: 'The study of musical structure, harmony, melody, rhythm, and the principles of composition.',
      to: 'The study of musical structure, harmony, melody, rhythm, and the principles of composition. The book-style map: notes are letters, chords are words, and scales are sentences. Notes lead to scales, intervals, the major scale and chords, then melody, tonal center, mode and rhythm.',
    },
    {
      label: 'Scales',
      from: 'A set of notes serving as the skeletal structure from which melodies and chords are extracted; built using universal intervals and named for their first note.',
      to: 'A set of notes serving as the skeletal structure from which melodies and chords are extracted; built using universal intervals and named for their first note. Every real scale is the major scale or a one-note change to it; a set with three adjacent half steps is a scale plus passing tones, not a scale.',
    },
    {
      label: 'Major Scale',
      from: 'The fundamental scale for each starting note; all other scales are named by how they differ from it.',
      to: 'The fundamental scale for each starting note; all other scales are named by how they differ from it. There is no separate minor scale: it is the Aeolian mode of the major scale. The key is just the major scale\'s root. Everything is a whole step except 3 to 4 and 7 to 8.',
    },
    {
      label: 'Scale 9th Chords',
      from: 'The four 9th chord types available from the Major Scale: Major 9th, Minor 9th, Minor 7b9, and Half Dim b9.',
      to: 'The five 9th chord types available from the Major Scale: Major 9th, Minor 9th, Minor 7b9, Dominant 9th, and Half Dim b9.',
    },
    {
      label: 'Augmented Major Scale',
      from: 'A Major Scale with a raised 5th (#5th); sometimes called the Harmonic Minor Scale when the root is arbitrarily moved to the 6th degree.',
      to: 'A Major Scale with a raised 5th (#5th); sometimes called the Harmonic Minor Scale when the root is arbitrarily moved to the 6th degree. Harmonizing it: any chord that contains the altered note changes quality, which is why it adds a diminished 7th (the other tables are in the book, pp. 139–142).',
    },
    {
      label: 'Melodic Minor Scale',
      from: 'A Major Scale with a lowered 3rd (b3rd).',
      to: 'A Major Scale with a lowered 3rd (b3rd). Any chord containing the altered note changes quality. A minor iv usually means melodic minor on the iv (= Mixolydian b6), as in Creep, Layla and Buddy Holly.',
    },
    {
      label: 'Harmonic Major Scale',
      from: 'A Major Scale with a lowered 6th (b6th).',
      to: 'A Major Scale with a lowered 6th (b6th). Any chord containing the altered note changes quality. It is rare because a minor iv is usually heard as melodic minor on the iv instead.',
    },
    {
      label: 'Pentatonic Scale',
      from: 'A Major Scale without the 4th or 7th; also the Major Scale of the 4th without its 1st and 4th, or the Major Scale of the 5th without its 3rd and 7th.',
      to: 'A Major Scale without the 4th or 7th; also the Major Scale of the 4th without its 1st and 4th, or the Major Scale of the 5th without its 3rd and 7th. The minor pentatonic is the same note set as the major pentatonic; the blues scale is the pentatonic plus a passing tone. Diminished and whole-tone "scales" are just chords repeated (two dim7s a half step apart; two augmented triads a whole step apart), so they are events, not scales.',
    },
    {
      label: 'Chord Shorthand',
      from: 'Capitalized Roman numeral = major; lowercase = minor; ° = diminished; Xm or X_ = minor; X+ = augmented; X/Y = X chord with Y bass note; V/X = the dominant of X (secondary dominant); V/V/X = the dominant of the dominant of X.',
      to: 'Capitalized Roman numeral = major; lowercase = minor; ° = diminished; Xm or X_ = minor; X+ = augmented; X/Y = X chord with Y bass note; V/X = the dominant of X (secondary dominant); V/V/X = the dominant of the dominant of X. Numerals always count from the I of the major scale, not the tonal center: Creep is I III IV iv, and a borrowed chord is written bII7. Δ = maj7 and ø = m7b5.',
    },
    {
      label: 'Minor 7b5/Half Diminished',
      from: 'R – b3 – b5 – b7',
      to: 'R – b3 – b5 – b7. V7 can replace it (Bm7b5 ≈ G7).',
    },
    {
      label: 'Diminished 7/dim7',
      from: 'R – b3 – b5 – bb7',
      to: 'R – b3 – b5 – bb7 (bb7 = 6). Symmetrical: any of its notes can be the root, and it resolves up a half step. It comes from the augmented major scale, usually leads to vi, and III can substitute for it.',
    },
    {
      label: 'Chord Progressions',
      from: 'Sequences of chords that create musical movement and structure.',
      to: 'Sequences of chords that create musical movement and structure. Pull comes from root motion by a 4th/5th plus half-step voice motion; G7 pulls harder than G because of its b7. Any equally tense chord can replace the V (Db add b9 → C; the tritone sub is just a half step above the target), and chords sharing most notes can be swapped (Cm ↔ Eb, the backdoor ii-V). Approach the next chord by half step (G → G#aug → C). Reharmonize a melody by choosing chords that contain the melody note.',
    },
    {
      label: 'The Overtone Series',
      from: 'Certain notes sound better together than others based on how they align with a note\'s natural overtones; lower notes have more audible overtones.',
      to: 'Certain notes sound better together than others based on how they align with a note\'s natural overtones; lower notes have more audible overtones. The brain collapses overtones into one fundamental, and timbre is the relative loudness of the overtones. The series starts with octaves, 5ths and major 3rds, so the 5th reinforces the root; low clusters (C + C#) sound muddy, which is why bass parts are single notes and a piano left hand plays octaves and 5ths. Equal temperament cannot match the series (barbershop singers flatten the b7).',
    },
    {
      label: 'Tension',
      from: 'The feeling of unmet expectation in music, resolved when that expectation is met; approximately 25% tension across melodic contour, scale, and rhythm is ideal.',
      to: 'The feeling of unmet expectation in music, resolved when that expectation is met; approximately 25% tension across melodic contour, scale, and rhythm is ideal. The V spot is simply where to put tension (outside notes, odd rhythm), so you do not need to learn V-chord licks.',
    },
    {
      label: 'Dominant Chord (Tension)',
      from: 'The V chord in every key creates maximum tension that resolves by returning to the I; adding intervals (V7, V9, V11, V13) increases tension further.',
      to: 'The V chord in every key creates maximum tension that resolves by returning to the I; adding intervals (V7, V9, V11, V13) increases tension further. The diminished triad works as a rootless V7, and V7 can replace the vii m7b5 (Bm7b5 ≈ G7).',
    },
    {
      label: 'Melody',
      from: 'A musical entity moving simultaneously with chords using notes from the current progression; tends to follow a linear half-step path within a scale and, after leaping, returns in the opposite direction (melodic contour/gravity).',
      to: 'A musical entity moving simultaneously with chords using notes from the current progression; tends to follow a linear half-step path within a scale and, after leaping, returns in the opposite direction (melodic contour/gravity). Chord tones go on strong beats, other scale tones on weak beats, and chromatic notes on the weakest subdivisions. A leap larger than a 3rd usually turns back; reversing the contour gives the new direction weight. Exercise: write the melody, then the bass, then fill in the chords.',
    },
    {
      label: 'Basslines',
      from: 'The lowest notes in chords experienced as a melody, with a progression potentially different from the overall chord progression.',
      to: 'The lowest notes in chords experienced as a melody, with a progression potentially different from the overall chord progression. Bass shapes the tonal center and feel more than anything except rhythm; a half-step descending bass under changing chords (Hotel California) is a classic. Compose melody and bass first, then the chords. The bass locks to the kick and lays off the snare. Leave out the key\'s root note and listeners fill it in.',
    },
    {
      label: 'Less is More/Space',
      from: 'The principle that silence and restraint are as expressive as the notes themselves.',
      to: 'The principle that silence and restraint are as expressive as the notes themselves. Fewer harmony notes give the melody more room and make a louder, cleaner mix; leave space for the snare. Hold back the note that defines the key (F vs F#) until the chorus, since the pentatonic\'s ambiguity lets listeners fill the gap. Hit songs have fewer parts.',
    },
    {
      label: 'Cycle of Fourths',
      from: 'A circular arrangement of the 12 keys where each key is a perfect fourth above the previous.',
      to: 'A circular arrangement of the 12 keys where each key is a perfect fourth above the previous. Mostly useless in practice: it only covers major-scale moves by a 4th/5th, while real key changes alter one or two notes in any direction. Guitar trick: the same fret on the E, A and D strings shows the neighbouring major scales, the I/IV/V chords and which major scales contain a chord; minor chords are 3 frets down.',
    },
    {
      label: 'Tonal Center',
      from: 'The main note everything else is compared to in a piece — the note that most resolves tension.',
      to: 'The main note everything else is compared to in a piece — the note that most resolves tension. A fifth factor is historical expectation: in a 12-bar blues the I stays home even when every chord changes scale. When the center is ambiguous, ears default to Ionian or Aeolian, and a tie can alternate (Sweet Home Alabama: D vs G). The tonal center is what sets the mode.',
    },
    {
      label: 'Mode',
      from: 'How our brains experience the tonal center — a specific character or feeling created by which degree of the major scale is treated as home.',
      to: 'How our brains experience the tonal center — a specific character or feeling created by which degree of the major scale is treated as home. The bassline and chords set the mode; melody, starting note and fretboard position barely affect it. Modes are not separate scales: a mode of an altered scale is named "Phrygian of Augmented Major", not "Phrygian Dominant". To hear a mode, judge the 3rd first, then the 6th/7th, then the special note (Lydian #4, Mixolydian b7, Dorian major 6). Modes are not up to interpretation, and you cannot play a mode on top of a backing track.',
    },
    {
      label: 'Ionian (1)',
      from: 'The major scale itself; bright and resolved.',
      to: 'The major scale itself; bright and resolved. 1 2 3 4 5 6 7. Demo: C – F – G – F = C Ionian.',
    },
    {
      label: 'Dorian (2)',
      from: 'A minor mode with a raised 6th; used widely in jazz and folk.',
      to: 'A minor mode with a major 6th (minor 3rd plus major 6th). 1 2 b3 4 5 6 b7. Demo: Dm7 – G7 = D Dorian.',
    },
    {
      label: 'Phrygian (3)',
      from: 'A dark minor mode with a lowered 2nd; common in flamenco and metal.',
      to: 'A minor mode with a lowered 2nd. 1 b2 b3 4 5 b6 b7. Demo: Em – F – Em – Dm = E Phrygian.',
    },
    {
      label: 'Lydian (4)',
      from: 'A major mode with a raised 4th; dreamy and floating in quality.',
      to: 'A major mode with a raised 4th (major 3rd plus augmented 4th). 1 2 3 #4 5 6 7. Demo: Fadd9add#11 – G/F = F Lydian.',
    },
    {
      label: 'Mixolydian (5)',
      from: 'A major mode with a lowered 7th; common in rock and blues.',
      to: 'A major mode with a lowered 7th (major 3rd plus minor 7th). 1 2 3 4 5 6 b7. Demo: G – F – C = G Mixolydian.',
    },
    {
      label: 'Aeolian (6)',
      from: 'The natural minor scale; melancholic and common across many styles.',
      to: 'The natural minor scale: the minor scale is just the Aeolian mode of the major scale. 1 2 b3 4 5 b6 b7. Demo: Am – G – F – G = A Aeolian.',
    },
    {
      label: 'Locrian (7)',
      from: 'A diminished mode with lowered 2nd and 5th; highly unstable and rarely used as a tonal center.',
      to: 'A diminished mode with lowered 2nd and 5th. 1 b2 b3 4 b5 b6 b7. Demo: Bm7b5 – Am = B Locrian.',
    },
    {
      label: 'Secondary Dominant Chords',
      from: 'Between chord X and chord Y, inserting the dominant of Y creates tension that resolves with Y\'s arrival.',
      to: 'Between chord X and chord Y, inserting the dominant of Y creates tension that resolves with Y\'s arrival. Written V/iii; chains such as A7 – D7 – G are V/V/I. In blues, each 7th chord is the V of its own major scale. Example: C – E7 – Am – C7 – F – D7 – G7.',
    },
    {
      label: 'Rhythm',
      from: 'What we sense as an underlying pattern or loop within which we experience strong (more important) and weak beats.',
      to: 'What we sense as an underlying pattern or loop within which we experience strong (more important) and weak beats. Pitch is itself rhythm (frequency). Displacing the same melody by a 16th or a triplet changes its meaning and tension. Rhythm is the most important element: rhythm is the drawing, notes are the colour.',
    },
  ],
}

// Each entry edits one stored custom node, found by `id`, only while it is
// still custom and has exactly `label` and `summary` ('' for none), so a node
// the owner has edited since, or a built-in node that happens to share the
// id on another map, is left alone. `set` holds the new label and/or summary.
// A `swap` entry exchanges the labels and sibling order of two such nodes,
// so each keeps its summary and subtree under the other's placeholder.
// A `mergeInto` entry ({ id, label } of the node to keep) merges a duplicate
// custom node into another node, as a structural `remove` does; with
// `takeSummary` the kept node shows the duplicate's summary and keeps its own
// as a note.
// An entry without `summary` matches whatever summary the node has.
// A `markCustom` entry instead turns one stored built-in node, found by `id`
// and `label`, into a custom node keeping the summary it shows, for a node
// whose label the built-in taxonomy does not list, so no prune can drop it.
// Use the other entries only for custom nodes, which have no built-in text to fix.
export const NODE_EDITS_BY_VERSION = {
  9: [
    {
      id: 3295,
      label: 'x[y]',
      summary: 'Selects any element that has the attribute x, regardless of its value.',
      set: { summary: 'Mapping access: returns the value stored for key y in mapping x, or the value type\'s zero value if y was never set.' },
    },
    {
      id: 2419,
      label: '>=0.8.7',
      summary: 'Returns true if the left operand is greater than or equal to the right operand.',
      set: { summary: 'Any compiler version 0.8.7 or newer, including 0.9.0 and later breaking releases.' },
    },
    { id: 2603, label: '^0.8.7', summary: '', set: { summary: 'Any 0.8.x compiler from 0.8.7 up: the same as >=0.8.7 <0.9.0.' } },
    { id: 2604, label: '0.8.7', summary: '', set: { summary: 'Exactly compiler version 0.8.7.' } },
    // In `address x y = z;` visibility comes before the name, as in `address public owner = ...;`.
    {
      swap: [
        { id: 2467, label: 'x', summary: 'the variable name' },
        { id: 3059, label: 'y', summary: 'optional visibility modifiers' },
      ],
    },
    { id: 2427, label: 'True', summary: '', set: { label: 'true' } },
    { id: 2428, label: 'False', summary: '', set: { label: 'false' } },
    { id: 3105, label: 'Default Value', summary: 'False', set: { summary: 'false' } },
    {
      id: 3414,
      label: 'selfdestruct',
      summary: 'destroys a contract and forwards its remaining ETH balance to a specified address, though it is deprecated and its behavior is changing in future Ethereum upgrades.',
      set: { summary: 'sends the contract\'s whole ETH balance to a specified address. Since the Dencun upgrade (EIP-6780, March 2024) it deletes the contract\'s code and storage only when called in the transaction that created the contract; otherwise it only sends the ETH. Deprecated since Solidity 0.8.18.' },
    },
    {
      id: 3316,
      label: 'x',
      summary: 'the name of the event.  Typically contractname_event (this is an industry standard.',
      set: { summary: 'the name of the event, conventionally in CapWords (e.g. Transfer, Approval).' },
    },
    {
      id: 3293,
      label: 'Arrays',
      summary: 'A fixed-size, contiguous block of memory storing elements of the same type with O(1) random access.',
      set: { summary: 'An ordered collection of same-type elements, of fixed or dynamic length, accessed by zero-based index.' },
    },
    {
      id: 3183,
      label: 'Custom Errors',
      summary: 'named, optionally parameterized error types declared at the contract level that can only be triggered with revert, and are more gas efficient than string messages.',
      set: { summary: 'named, optionally parameterized error types, triggered with revert or (since 0.8.26 via IR, 0.8.27 in the legacy pipeline) require(condition, MyError()), and more gas efficient than string messages.' },
    },
  ],
  14: [
    // Operation Horev began on 22 Dec 1948; the 1949 copy is the same node.
    {
      id: 1496,
      label: 'Operation Horev (Dec. - Jan.)',
      summary: 'The large-scale Israeli offensive against Egyptian forces in the Western Negev, pushing into the Sinai and forcing Egypt to seek an armistice.',
      mergeInto: { id: 1377, label: 'Operation Horev (Dec. - Jan.)' },
    },
    // Aliyah Bet ran until May 1948.
    {
      id: 1499,
      label: 'Aliyah Bet (1934 - 1947)',
      summary: 'Clandestine Jewish immigration to Palestine carried out in defiance of British restrictions, organized to rescue Jews from persecution in Europe.',
      mergeInto: { id: 1527, label: 'Aliyah Bet (1934 - 1948)' },
    },
    {
      id: 1455,
      label: 'Iranian Revolution (Jan. - Apr.)',
      summary: 'The overthrow of the Shah\'s regime and establishment of an Islamic Republic under Ayatollah Khomeini, fundamentally reshaping the Middle East.',
      mergeInto: { id: 1252, label: 'Iranian Revolution of 1979' },
    },
    // The Cold War node restated its Cold War Era parent; its events move up a level.
    {
      id: 1391,
      label: 'The Cold War (1947 - 1991)',
      summary: 'a decades-long global struggle for ideological and geopolitical supremacy between the United States and the Soviet Union, characterized by proxy wars, nuclear brinkmanship, and the eventual collapse of the Eastern Bloc in 1991.',
      mergeInto: { id: 208, label: 'Cold War Era (1947 - 1991)' },
      takeSummary: true,
    },
  ],
  15: [
    // History nodes stored as built-in under labels the taxonomy does not list.
    { markCustom: true, id: 1374, label: 'Operation Dani (July)' },
    { markCustom: true, id: 1375, label: 'Operation Yoav (Oct.)' },
    { markCustom: true, id: 1376, label: 'Operation Hiram (Oct.)' },
    { markCustom: true, id: 1377, label: 'Operation Horev (Dec. - Jan.)' },
    { markCustom: true, id: 1449, label: 'Palestine Liberation Organization Founded (1964)' },
    { markCustom: true, id: 1458, label: 'Iran\'s Axis of Resistance Formed (1979 - present)' },
    { markCustom: true, id: 1459, label: 'Saudi Arabia\'s Conservative Sunni Wahabi Network Formed (1979)' },
    { markCustom: true, id: 1460, label: 'Pakistan\'s Deobandi Network Formed (1980 - present)' },
    { markCustom: true, id: 1466, label: 'Non-State Salafi-jihadist Extremist Groups Formed (1988 - present)' },
    // Typo in a Personal node.
    { id: 1976, label: 'Stigmatism', set: { label: 'Astigmatism' } },
  ],
}

const buildChildrenByParent = (mapNodes) => {
  const childrenByParent = new Map()
  for (const node of mapNodes) {
    if (node.parentId === null || node.parentId === undefined) continue
    if (!childrenByParent.has(node.parentId)) childrenByParent.set(node.parentId, [])
    childrenByParent.get(node.parentId).push(node)
  }
  return childrenByParent
}

const countDescendants = (childrenByParent, nodeId) => {
  let count = 0
  const stack = [nodeId]
  while (stack.length > 0) {
    const children = childrenByParent.get(stack.pop()) || []
    count += children.length
    for (const child of children) stack.push(child.id)
  }
  return count
}

const isAncestorOrSelf = (byId, ancestorId, nodeId) => {
  const visited = new Set()
  let current = byId.get(nodeId)
  while (current && !visited.has(current.id)) {
    if (current.id === ancestorId) return true
    visited.add(current.id)
    current = byId.get(current.parentId)
  }
  return false
}

const isBuiltIn = (node) => !node.isCustom && !node.isPersonal

// Every node accepted by `accepts` whose label chain ends with `path`, oldest first.
const nodesAtPath = (mapNodes, byId, path, accepts = isBuiltIn) => {
  const matches = mapNodes.filter((node) => {
    if (!accepts(node)) return false
    let current = node
    for (let i = path.length - 1; i >= 0; i--) {
      if (!current || current.label !== path[i]) return false
      current = byId.get(current.parentId)
    }
    return true
  })
  return matches.sort((a, b) => a.id - b.id)
}

const findHome = (mapNodes, byId, homePath) => nodesAtPath(mapNodes, byId, homePath)[0] || null

const subtreeIds = (childrenByParent, nodeId) => {
  const ids = [nodeId]
  for (let i = 0; i < ids.length; i++) {
    for (const child of childrenByParent.get(ids[i]) || []) ids.push(child.id)
  }
  return ids
}

const holdsOwnerContent = (node) =>
  Boolean(node.isCustom || node.isPersonal || node.summary || (Array.isArray(node.notes) && node.notes.length > 0))

// Like holdsOwnerContent, but a stored summary equal to one of `knownSummaries`
// is not the owner's.
const holdsOwnerContentBesides = (node, knownSummaries) =>
  holdsOwnerContent({ ...node, summary: knownSummaries.includes(node.summary) ? undefined : node.summary })

const dropBareCopies = (mapNodes, { label, homePath }) => {
  const byId = new Map(mapNodes.map((node) => [node.id, node]))
  const home = findHome(mapNodes, byId, homePath)
  const childrenByParent = buildChildrenByParent(mapNodes)
  const removed = new Set()
  for (const node of mapNodes) {
    if (node.label !== label || node.isCustom || node.isPersonal || removed.has(node.id)) continue
    if (home && node.parentId === home.id) continue
    const ids = subtreeIds(childrenByParent, node.id)
    if (ids.some((id) => holdsOwnerContent(byId.get(id)))) continue
    for (const id of ids) removed.add(id)
  }
  if (removed.size === 0) return { nodes: mapNodes, changed: false }
  return { nodes: mapNodes.filter((node) => !removed.has(node.id)), changed: true }
}

const maxIdOf = (mapNodes) =>
  mapNodes.reduce((max, node) => (Number.isFinite(node.id) ? Math.max(max, node.id) : max), 0)

// Stores the built-in child `label` under `parent` the way expanding it would:
// a parent without built-in children gets its full built-in set, otherwise
// just that child. Returns null when the taxonomy does not list it there.
const storeBuiltInChild = (mapNodes, parent, label, topicSubdivisions) => {
  const excluded = parent.excludedChildLabels || []
  const expected = (topicSubdivisions[parent.label] || []).filter((childLabel) => !excluded.includes(childLabel))
  if (!expected.includes(label)) return null
  const children = mapNodes.filter((node) => node.parentId === parent.id)
  const taken = new Set(children.map((child) => child.label).filter((childLabel) => childLabel !== label))
  const labels = children.some((child) => !child.isCustom) ? [label] : [...new Set(expected)].filter((l) => !taken.has(l))
  const hidden = children[0]?.hidden ?? true
  let maxId = maxIdOf(mapNodes)
  const created = labels.map((childLabel) => ({ id: ++maxId, label: childLabel, parentId: parent.id, hidden }))
  return { nodes: [...mapNodes, ...created], child: created.find((node) => node.label === label) }
}

// Finds the deepest stored node along `homePath` and creates the levels below
// it with storeBuiltInChild.
const ensureHome = (mapNodes, homePath, topicSubdivisions) => {
  const byId = new Map(mapNodes.map((node) => [node.id, node]))
  let depth = homePath.length
  let anchor = findHome(mapNodes, byId, homePath)
  while (!anchor && depth > 1) anchor = findHome(mapNodes, byId, homePath.slice(0, --depth))
  if (!anchor) return null

  let nodes = mapNodes
  for (const label of homePath.slice(depth)) {
    const stored = storeBuiltInChild(nodes, anchor, label, topicSubdivisions)
    if (!stored) return null
    nodes = stored.nodes
    anchor = stored.child
  }
  return { nodes, home: anchor }
}

const mergeNotes = (targetNotes, sourceNotes) => {
  if (!Array.isArray(sourceNotes) || sourceNotes.length === 0) return targetNotes
  const existing = Array.isArray(targetNotes) ? targetNotes : []
  const existingIds = new Set(existing.map((note) => note.id))
  const additions = sourceNotes.filter((note) => !existingIds.has(note.id))
  return additions.length > 0 ? [...existing, ...additions] : targetNotes
}

const consolidateBuiltInNode = (mapNodes, { label, homePath }, builtInSummary, topicSubdivisions) => {
  const storedNodes = mapNodes
  let byId = new Map(mapNodes.map((node) => [node.id, node]))
  let home = findHome(mapNodes, byId, homePath)
  const copies = mapNodes.filter((node) => node.label === label && !node.isCustom && !node.isPersonal)
  if (!home && copies.length > 0) {
    const ensured = ensureHome(mapNodes, homePath, topicSubdivisions)
    if (ensured) {
      mapNodes = ensured.nodes
      home = ensured.home
      byId = new Map(mapNodes.map((node) => [node.id, node]))
    }
  }
  if (!home) return { nodes: storedNodes, changed: false }

  const childrenByParent = buildChildrenByParent(mapNodes)
  const homeChildren = childrenByParent.get(home.id) || []

  if (copies.length === 0) {
    // Nothing stored yet. A home whose built-in children are already stored
    // never regenerates new ones on expand, so add the node here.
    const homeHasPredefined = homeChildren.some((child) => !child.isCustom)
    const excluded = (home.excludedChildLabels || []).includes(label)
    if (!homeHasPredefined || excluded) return { nodes: mapNodes, changed: false }
    const maxId = maxIdOf(mapNodes)
    const created = { id: maxId + 1, label, parentId: home.id, hidden: homeChildren[0]?.hidden ?? true }
    return { nodes: [...mapNodes, created], changed: true }
  }

  const byRichness = (a, b) =>
    countDescendants(childrenByParent, b.id) - countDescendants(childrenByParent, a.id) || a.id - b.id
  const copiesAtHome = copies.filter((node) => node.parentId === home.id).sort(byRichness)
  const canonical = copiesAtHome[0] || [...copies].sort(byRichness)[0]
  if (isAncestorOrSelf(byId, canonical.id, home.id)) return { nodes: storedNodes, changed: false }

  let nodes = mapNodes
  const created = []
  if (canonical.parentId !== home.id) {
    const moved = { ...canonical, parentId: home.id, hidden: homeChildren[0]?.hidden ?? (home.hidden || canonical.hidden) }
    delete moved.order
    nodes = nodes.map((node) => (node.id === canonical.id ? moved : node))

    // addChildren only generates built-in children for a node that has none,
    // so a home that was never expanded gets its full built-in set here.
    if (!homeChildren.some((child) => !child.isCustom)) {
      const skip = new Set([label, ...(home.excludedChildLabels || []), ...homeChildren.map((child) => child.label)])
      const maxId = maxIdOf(mapNodes)
      for (const childLabel of topicSubdivisions[home.label] || []) {
        if (skip.has(childLabel)) continue
        skip.add(childLabel)
        created.push({ id: maxId + created.length + 1, label: childLabel, parentId: home.id, hidden: moved.hidden })
      }
    }
  }

  for (const copy of copies) {
    if (copy.id === canonical.id || !nodes.some((node) => node.id === copy.id)) continue
    // Merging an ancestor of the canonical node into it would create a cycle.
    if (isAncestorOrSelf(new Map(nodes.map((node) => [node.id, node])), copy.id, canonical.id)) continue
    nodes = mergeNode(nodes, copy.id, canonical.id, builtInSummary)
  }

  if (nodes === mapNodes) return { nodes: storedNodes, changed: false }
  return { nodes: [...nodes, ...created], changed: true }
}

const withoutOrder = (node) => {
  const copy = { ...node }
  delete copy.order
  return copy
}

const labelPathOf = (mapNodes, nodeId) => {
  const byId = new Map(mapNodes.map((node) => [node.id, node]))
  const labels = []
  const visited = new Set()
  for (let node = byId.get(nodeId); node && !visited.has(node.id); node = byId.get(node.parentId)) {
    visited.add(node.id)
    labels.unshift(node.label)
  }
  return labels
}

// Merges the node `sourceId` into `targetId`: notes carry over, children merge
// with namesakes or move across, and the source node is removed. The target
// keeps its summary; a different one shown on the source becomes a note naming
// `sourcePath`, the source's label path before the migration moved it.
const mergeNode = (mapNodes, sourceId, targetId, builtInSummary, sourcePath = labelPathOf(mapNodes, sourceId)) => {
  let nodes = mapNodes
  const merge = (fromId, toId, fromPath) => {
    const source = nodes.find((node) => node.id === fromId)
    const target = nodes.find((node) => node.id === toId)
    const fields = {}
    let notes = mergeNotes(target.notes, source.notes)
    const displayed = (node) => node.summary || (!node.isCustom ? builtInSummary(node.label) : '')
    const shown = displayed(source)
    if (!target.summary && source.summary) fields.summary = source.summary
    else if (!displayed(target) && shown) fields.summary = shown
    else if (shown && shown !== displayed(target)) {
      notes = mergeNotes(notes, [{ id: `merged-summary-${fromId}`, text: `Merged from ${fromPath.join(' > ')}: ${shown}`, level: 0 }])
    }
    if (notes !== target.notes) fields.notes = notes
    if (Object.keys(fields).length > 0) nodes = nodes.map((node) => (node.id === toId ? { ...node, ...fields } : node))

    for (const child of nodes.filter((node) => node.parentId === fromId)) {
      const match = nodes.find((node) => node.parentId === toId && node.label === child.label)
      if (match) merge(child.id, match.id, [...fromPath, child.label])
      else nodes = nodes.map((node) => (node.id === child.id ? withoutOrder({ ...node, parentId: toId }) : node))
    }
    nodes = nodes.filter((node) => node.id !== fromId)
  }
  merge(sourceId, targetId, sourcePath)
  return nodes
}

// Puts `node` (already updated in `mapNodes`) under `parentId`, merging it into
// a namesake already there. `sourcePath` is its label path before the update.
const settleUnder = (mapNodes, nodeId, parentId, builtInSummary, sourcePath) => {
  const namesake = mapNodes.find((node) => {
    if (node.parentId !== parentId || node.id === nodeId) return false
    return node.label === mapNodes.find((n) => n.id === nodeId).label
  })
  return namesake ? mergeNode(mapNodes, nodeId, namesake.id, builtInSummary, sourcePath) : mapNodes
}

const renameBuiltInNode = (mapNodes, { rename, label, dropSummaries = [] }, builtInSummary) => {
  let nodes = mapNodes
  const byId = new Map(mapNodes.map((node) => [node.id, node]))
  for (const match of nodesAtPath(mapNodes, byId, rename)) {
    if (match.label === label && !dropSummaries.includes(match.summary)) continue
    const sourcePath = labelPathOf(nodes, match.id)
    nodes = nodes.map((node) => {
      if (node.id !== match.id) return node
      const renamed = { ...node, label }
      if (dropSummaries.includes(node.summary)) delete renamed.summary
      return renamed
    })
    nodes = settleUnder(nodes, match.id, match.parentId, builtInSummary, sourcePath)
  }
  return { nodes, changed: nodes !== mapNodes }
}

const addBuiltInNode = (mapNodes, { add, under, everyCopy }, topicSubdivisions) => {
  const byId = new Map(mapNodes.map((node) => [node.id, node]))
  const childrenByParent = buildChildrenByParent(mapNodes)
  let maxId = maxIdOf(mapNodes)
  const created = []
  const accepts = everyCopy ? (node) => !node.isPersonal : isBuiltIn
  for (const parent of nodesAtPath(mapNodes, byId, under, accepts)) {
    // A label the taxonomy has since moved elsewhere (a named idea now under
    // a subcategory) is no longer added here.
    const expected = topicSubdivisions[parent.label]
    if (expected && !expected.includes(add)) continue
    const children = childrenByParent.get(parent.id) || []
    if (!children.some((child) => !child.isCustom) && !(everyCopy && children.length === 0)) continue
    if (children.some((child) => child.label === add)) continue
    if ((parent.excludedChildLabels || []).includes(add)) continue
    created.push({ id: ++maxId, label: add, parentId: parent.id, hidden: children[0]?.hidden ?? true })
  }
  if (created.length === 0) return { nodes: mapNodes, changed: false }
  return { nodes: [...mapNodes, ...created], changed: true }
}

const moveBuiltInNode = (mapNodes, { move, id, into }, builtInSummary) => {
  let nodes = mapNodes
  const accepts = id === undefined ? isBuiltIn : (node) => node.id === id
  for (const source of nodesAtPath(mapNodes, new Map(mapNodes.map((node) => [node.id, node])), move, accepts)) {
    let byId = new Map(nodes.map((node) => [node.id, node]))
    let target = findHome(nodes, byId, into)
    if (!target) {
      const parent = findHome(nodes, byId, into.slice(0, -1))
      if (!parent) continue
      target = { id: maxIdOf(nodes) + 1, label: into.at(-1), parentId: parent.id, hidden: source.hidden }
      nodes = [...nodes, target]
      byId = new Map(nodes.map((node) => [node.id, node]))
    }
    if (isAncestorOrSelf(byId, source.id, target.id)) continue
    const targetChildren = nodes.filter((node) => node.parentId === target.id && node.id !== source.id)
    const hidden = targetChildren[0]?.hidden ?? (target.hidden || source.hidden)
    const sourcePath = labelPathOf(nodes, source.id)
    nodes = nodes.map((node) => (node.id === source.id ? withoutOrder({ ...node, parentId: target.id, hidden }) : node))
    nodes = settleUnder(nodes, source.id, target.id, builtInSummary, sourcePath)
  }
  return { nodes, changed: nodes !== mapNodes }
}

// Moves the built-in nodes stored at each of `refile`'s label paths under the
// built-in node at `into`, with their ids, notes and subtrees, merging one into
// a namesake already there. A missing home and the levels above it are stored
// as expanding them would; a home that held no built-in children before also
// gets the rest of its built-in set, so it never needs expanding again, less
// any label the owner took out of a parent a refile path names.
const refileBuiltInNodes = (mapNodes, { refile, into }, builtInSummary, topicSubdivisions) => {
  const byIdAtStart = new Map(mapNodes.map((node) => [node.id, node]))
  const sources = refile.flatMap((path) => nodesAtPath(mapNodes, byIdAtStart, path))
  if (sources.length === 0) return { nodes: mapNodes, changed: false }

  let nodes = mapNodes
  let home = findHome(nodes, byIdAtStart, into)
  if (!home) {
    const ensured = ensureHome(nodes, into, topicSubdivisions)
    if (!ensured) return { nodes: mapNodes, changed: false }
    nodes = ensured.nodes
    home = ensured.home
  }
  const homeChildren = nodes.filter((node) => node.parentId === home.id)
  const hidden = homeChildren[0]?.hidden ?? (home.hidden || sources[0].hidden)
  const moved = []
  for (const source of sources) {
    if (isAncestorOrSelf(new Map(nodes.map((node) => [node.id, node])), source.id, home.id)) continue
    const sourcePath = labelPathOf(nodes, source.id)
    nodes = nodes.map((node) => (node.id === source.id ? withoutOrder({ ...node, parentId: home.id, hidden }) : node))
    nodes = settleUnder(nodes, source.id, home.id, builtInSummary, sourcePath)
    moved.push(source.label)
  }
  if (moved.length === 0) return { nodes: mapNodes, changed: false }

  if (!homeChildren.some((child) => !child.isCustom)) {
    const present = new Set(nodes.filter((node) => node.parentId === home.id).map((node) => node.label))
    const expected = [...new Set(expectedChildren(home, topicSubdivisions))].filter((label) => !present.has(label))
    const oldParents = refile.flatMap((path) => nodesAtPath(mapNodes, byIdAtStart, path.slice(0, -1)))
    const ownerExcluded = new Set(oldParents.flatMap((parent) => parent.excludedChildLabels || []))
    const dropped = expected.filter((label) => ownerExcluded.has(label))
    let maxId = maxIdOf(nodes)
    const created = expected
      .filter((label) => !ownerExcluded.has(label))
      .map((label) => ({ id: ++maxId, label, parentId: home.id, hidden }))
    if (dropped.length > 0) {
      const excludedChildLabels = [...(home.excludedChildLabels || []), ...dropped]
      nodes = nodes.map((node) => (node.id === home.id ? { ...node, excludedChildLabels } : node))
    }
    nodes = [...nodes, ...created]
  }
  return { nodes, changed: true }
}

// For every non-Personal copy of the node at `regroup`, moves its stored
// built-in children labelled one of `labels` under its child `into` (a new
// subcategory), with their ids, notes and subtrees. `into` is created as a
// built-in node showing where the children showed, and the moved children are
// left collapsed under it. Labels the owner deleted from the copy (its
// excludedChildLabels) are excluded on `into` too, and one the owner renamed
// (a custom child still showing that label's built-in summary) moves with the
// rest. When every one of `labels` was deleted and none is stored, `into`
// itself is excluded on the copy.
const regroupBuiltInChildren = (mapNodes, { regroup, into, labels }, builtInSummary) => {
  let nodes = mapNodes
  const parents = nodesAtPath(mapNodes, new Map(mapNodes.map((node) => [node.id, node])), regroup, (node) => !node.isPersonal)
  for (const { id: parentId } of parents) {
    const parent = nodes.find((node) => node.id === parentId)
    const parentExcluded = parent.excludedChildLabels || []
    const deleted = labels.filter((label) => parentExcluded.includes(label))
    // An idea the owner renamed is a custom node still showing its old built-in summary.
    const renamedFrom = new Set(deleted.map((label) => builtInSummary(label)).filter(Boolean))
    const sources = nodes.filter((node) => node.parentId === parentId && !node.isPersonal
      && (node.isCustom ? renamedFrom.has(node.summary) : labels.includes(node.label)))
    let home = nodes.find((node) => node.parentId === parentId && node.label === into && !node.isPersonal)
    if (sources.length === 0 && deleted.length === 0) continue
    if (sources.length === 0 && !home && deleted.length === labels.length) {
      if (!parentExcluded.includes(into)) nodes = excludeChildLabel(nodes, parentId, into)
      continue
    }
    if (!home) {
      const siblings = nodes.filter((node) => node.parentId === parentId)
      home = { id: maxIdOf(nodes) + 1, label: into, parentId, hidden: sources[0]?.hidden ?? siblings[0]?.hidden ?? true }
      nodes = [...nodes, home]
    }
    const homeExcluded = home.excludedChildLabels || []
    const newlyExcluded = deleted.filter((label) => !homeExcluded.includes(label))
    if (newlyExcluded.length > 0) {
      const excludedChildLabels = [...homeExcluded, ...newlyExcluded]
      nodes = nodes.map((node) => (node.id === home.id ? { ...node, excludedChildLabels } : node))
    }
    for (const source of sources) {
      const sourcePath = labelPathOf(nodes, source.id)
      const collapsed = new Set(subtreeIds(buildChildrenByParent(nodes), source.id))
      nodes = nodes.map((node) => {
        if (node.id === source.id) return withoutOrder({ ...node, parentId: home.id, hidden: true })
        return collapsed.has(node.id) ? { ...node, hidden: true } : node
      })
      nodes = settleUnder(nodes, source.id, home.id, builtInSummary, sourcePath)
    }
  }
  return { nodes, changed: nodes !== mapNodes }
}

// For every non-Personal copy of the node at `reorder`, puts its stored
// built-in children labelled one of `labels` into the order of `labels`. Only
// a stored `order` (an admin reorder) can override the built-in order, so the
// children that hold one swap those same order values among themselves, in
// the new order; children without one, and the owner's own nodes, keep
// theirs, so a custom node stays where it was placed.
const reorderBuiltInChildren = (mapNodes, { reorder, labels }) => {
  const byId = new Map(mapNodes.map((node) => [node.id, node]))
  const parentIds = new Set(nodesAtPath(mapNodes, byId, reorder, (node) => !node.isPersonal).map((node) => node.id))
  const newOrder = new Map()
  for (const parentId of parentIds) {
    const ordered = mapNodes
      .filter((node) => node.parentId === parentId && isBuiltIn(node) && labels.includes(node.label) && node.order !== undefined)
      .sort((a, b) => labels.indexOf(a.label) - labels.indexOf(b.label))
    const slots = ordered.map((node) => node.order).sort((a, b) => a - b)
    ordered.forEach((node, i) => { if (node.order !== slots[i]) newOrder.set(node.id, slots[i]) })
  }
  if (newOrder.size === 0) return { nodes: mapNodes, changed: false }
  return { nodes: mapNodes.map((node) => (newOrder.has(node.id) ? { ...node, order: newOrder.get(node.id) } : node)), changed: true }
}

const excludeChildLabel = (mapNodes, parentId, label) => mapNodes.map((node) => {
  if (node.id !== parentId || (node.excludedChildLabels || []).includes(label)) return node
  return { ...node, excludedChildLabels: [...(node.excludedChildLabels || []), label] }
})

const removeBuiltInNode = (mapNodes, { remove, mergeInto, as, summary: retiredSummary, exclude }, builtInSummary, topicSubdivisions) => {
  let nodes = mapNodes
  const sourceSummary = (label) => (label === remove.at(-1) && retiredSummary) || builtInSummary(label)
  for (const source of nodesAtPath(mapNodes, new Map(mapNodes.map((node) => [node.id, node])), remove)) {
    if (exclude) nodes = excludeChildLabel(nodes, source.parentId, source.label)
    const byId = new Map(nodes.map((node) => [node.id, node]))
    const notPersonal = (node) => !node.isPersonal
    let target = mergeInto && nodesAtPath(nodes, byId, [...mergeInto, as || source.label], notPersonal).find((node) => node.id !== source.id)
    if (!target && as) {
      const ensured = ensureHome(nodes, [...mergeInto, as], topicSubdivisions)
      if (ensured) {
        nodes = ensured.nodes
        target = ensured.home
      }
    }
    if (target) {
      nodes = mergeNode(nodes, source.id, target.id, sourceSummary)
      continue
    }
    const ids = subtreeIds(buildChildrenByParent(nodes), source.id)
    const ownerWrote = (id) => holdsOwnerContentBesides(byId.get(id), id === source.id && retiredSummary ? [retiredSummary] : [])
    if (ids.some(ownerWrote)) {
      const summary = source.summary || sourceSummary(source.label) || undefined
      nodes = nodes.map((node) => (node.id === source.id ? { ...node, isCustom: true, summary } : node))
    } else {
      const removed = new Set(ids)
      nodes = nodes.filter((node) => !removed.has(node.id))
    }
  }
  return { nodes, changed: nodes !== mapNodes }
}

const isRoot = (node) => node.parentId === null || node.parentId === undefined

const reachableIds = (mapNodes) => {
  const childrenByParent = buildChildrenByParent(mapNodes)
  const ids = new Set()
  const stack = mapNodes.filter(isRoot).map((node) => node.id)
  while (stack.length > 0) {
    const id = stack.pop()
    if (ids.has(id)) continue
    ids.add(id)
    for (const child of childrenByParent.get(id) || []) stack.push(child.id)
  }
  return ids
}

const expectedChildren = (node, topicSubdivisions) => {
  const excluded = node.excludedChildLabels || []
  return (topicSubdivisions[node.label] || []).filter((label) => !excluded.includes(label))
}

const describe = (node) => (node.isPersonal ? `#${node.id} (personal)` : `#${node.id} "${node.label}"`)

// Reattaches each node whose parent no longer exists (an orphan), oldest first:
// 1. It merges into its one reachable built-in namesake (narrowed to those
//    whose parent's built-in children list it): the namesake keeps its own
//    summary or takes the orphan's, notes and children carry over.
// 2. Otherwise its home is the one reachable node whose built-in children list
//    it, or else a built-in level that lists it, when exactly one reachable
//    node lists such a level; that level is stored first, and stored alone
//    among ordered siblings it takes the lowest free order, the slot its lost
//    copy left. An orphan holding nothing the owner wrote except summaries
//    already stored under its home (or under the one parent the owner took
//    its label out of) is a duplicate and is deleted; any other moves under
//    its home.
// 3. Without a home it is deleted if it holds nothing the owner wrote, and
//    otherwise left untouched.
// Personal orphans are left untouched. Before any of this, an unreachable node
// labelled as one of `dropArchived` is deleted with its subtree when that
// holds nothing the owner wrote beyond the built-in or archived summary.
// `log`, when given, collects one line per action.
const rehomeOrphans = (mapNodes, { dropArchived = [] }, builtInSummary, topicSubdivisions, log) => {
  const note = (line) => log?.push(line)
  const pathText = (mapNodesNow, id) => labelPathOf(mapNodesNow, id).join(' > ')
  let nodes = mapNodes
  const reachableAtStart = reachableIds(nodes)
  const byIdAtStart = new Map(nodes.map((node) => [node.id, node]))
  const childrenAtStart = buildChildrenByParent(nodes)
  const removed = new Set()
  for (const node of nodes) {
    const archived = dropArchived.find(({ label }) => label === node.label)
    if (!archived || reachableAtStart.has(node.id) || removed.has(node.id)) continue
    const ids = subtreeIds(childrenAtStart, node.id)
    const subtree = ids.map((id) => byIdAtStart.get(id))
    if (subtree.some((member) => holdsOwnerContentBesides(member, [builtInSummary(member.label), archived.summary]))) continue
    for (const id of ids) removed.add(id)
    note(`deleted ${describe(node)} (${ids.length} node(s)): archived off-map`)
  }
  if (removed.size > 0) nodes = nodes.filter((node) => !removed.has(node.id))
  const skipped = new Set()
  for (;;) {
    const byId = new Map(nodes.map((node) => [node.id, node]))
    const orphan = nodes
      .filter((node) => !isRoot(node) && !byId.has(node.parentId) && !skipped.has(node.id))
      .sort((a, b) => a.id - b.id)[0]
    if (!orphan) break
    skipped.add(orphan.id)
    if (orphan.isPersonal) {
      note(`left ${describe(orphan)} untouched: personal orphans are not moved`)
      continue
    }

    const childrenByParent = buildChildrenByParent(nodes)
    const reachable = [...reachableIds(nodes)].map((id) => byId.get(id)).filter((node) => !node.isPersonal)
    const subtree = subtreeIds(childrenByParent, orphan.id).map((id) => byId.get(id))
    const listsOrphan = (node) => expectedChildren(node, topicSubdivisions).includes(orphan.label)

    let namesakes = reachable.filter((node) => node.label === orphan.label && !node.isCustom)
    if (namesakes.length > 1) namesakes = namesakes.filter((node) => listsOrphan(byId.get(node.parentId) || {}))
    if (namesakes.length === 1) {
      const [target] = namesakes
      const summaryNote = orphan.summary && !target.summary ? ', summary copied' : ''
      nodes = mergeNode(nodes, orphan.id, target.id, builtInSummary, labelPathOf(nodes, orphan.id))
      note(`merged ${describe(orphan)} into ${describe(target)} at ${pathText(nodes, target.id)}${summaryNote}`)
      continue
    }

    const homes = reachable.filter(listsOrphan)
    let home = homes.length === 1 ? homes[0] : null
    let level = null
    if (!home) {
      const levels = reachable.flatMap((node) => expectedChildren(node, topicSubdivisions)
        .filter((label) => (topicSubdivisions[label] || []).includes(orphan.label))
        .filter((label) => !nodes.some((child) => child.parentId === node.id && child.label === label))
        .map((label) => ({ parent: node, label })))
      if (levels.length === 1) [level] = levels
    }

    // A parent the owner took this label out of (excludedChildLabels) does not
    // take it back, but a copy the owner refiled under it still counts.
    const refiledFrom = home || level ? [] : reachable.filter((node) =>
      (topicSubdivisions[node.label] || []).includes(orphan.label) && (node.excludedChildLabels || []).includes(orphan.label))
    const checkAt = home || (refiledFrom.length === 1 ? refiledFrom[0] : null)
    const storedThere = new Set(checkAt ? subtreeIds(childrenByParent, checkAt.id).map((id) => byId.get(id).summary).filter(Boolean) : [])
    const duplicate = subtree.every((node) =>
      !holdsOwnerContent({ ...node, summary: storedThere.has(node.summary) ? undefined : node.summary }))
    if (duplicate) {
      const removed = new Set(subtree.map((node) => node.id))
      nodes = nodes.filter((node) => !removed.has(node.id))
      const reason = checkAt ? `its summaries are already stored under ${describe(checkAt)}` : 'it holds nothing the owner wrote'
      note(`deleted ${describe(orphan)} (${subtree.length} node(s)): ${reason}`)
      continue
    }

    if (level) {
      const stored = storeBuiltInChild(nodes, level.parent, level.label, topicSubdivisions)
      const created = stored.nodes.slice(nodes.length)
      const siblings = nodes.filter((node) => node.parentId === level.parent.id)
      if (created.length === 1 && siblings.length > 0 && siblings.every((node) => Number.isInteger(node.order))) {
        const used = new Set(siblings.map((node) => node.order))
        let order = 0
        while (used.has(order)) order++
        stored.child.order = order
      }
      nodes = stored.nodes
      home = stored.child
      note(`created ${describe(home)} under ${describe(level.parent)} at ${pathText(nodes, level.parent.id)}`)
    }
    if (!home) {
      note(`left ${describe(orphan)} untouched: it has no home`)
      continue
    }

    const siblings = nodes.filter((node) => node.parentId === home.id)
    const hidden = siblings[0]?.hidden ?? (home.hidden || orphan.hidden)
    const sourcePath = labelPathOf(nodes, orphan.id)
    nodes = nodes.map((node) => (node.id === orphan.id ? withoutOrder({ ...node, parentId: home.id, hidden }) : node))
    note(`moved ${describe(orphan)} (${subtree.length} node(s)) under ${describe(home)} at ${pathText(nodes, home.id)}`)
    nodes = settleUnder(nodes, orphan.id, home.id, builtInSummary, sourcePath)
  }
  return { nodes, changed: nodes !== mapNodes }
}

const runStructuralMigration = (mapNodes, migration, builtInSummary, topicSubdivisions, log) => {
  if (migration.rehomeOrphans) return rehomeOrphans(mapNodes, migration, builtInSummary, topicSubdivisions, log)
  if (migration.rename) return renameBuiltInNode(mapNodes, migration, builtInSummary)
  if (migration.add) return addBuiltInNode(mapNodes, migration, topicSubdivisions)
  if (migration.regroup) return regroupBuiltInChildren(mapNodes, migration, builtInSummary)
  if (migration.reorder) return reorderBuiltInChildren(mapNodes, migration)
  if (migration.move) return moveBuiltInNode(mapNodes, migration, builtInSummary)
  if (migration.refile) return refileBuiltInNodes(mapNodes, migration, builtInSummary, topicSubdivisions)
  if (migration.remove) return removeBuiltInNode(mapNodes, migration, builtInSummary, topicSubdivisions)
  return consolidateBuiltInNode(mapNodes, migration, builtInSummary, topicSubdivisions)
}

// builtInSummary(label) returns the built-in summary text for a label, so a
// merged copy's displayed summary can be kept on a custom node.
// topicSubdivisions maps a label to its built-in child labels.
// log, when given, collects a line per orphan rehoming action.
export const applyStructuralMigrations = (mapNodes, builtInSummary = () => '', topicSubdivisions = {}, log = null) => {
  if (!Array.isArray(mapNodes)) return { nodes: [], changed: false }

  const orderedVersions = Object.keys(STRUCTURAL_MIGRATIONS_BY_VERSION)
    .map((version) => Number(version))
    .sort((a, b) => a - b)

  let nodes = mapNodes
  let changed = false
  for (const version of orderedVersions) {
    for (const migration of STRUCTURAL_MIGRATIONS_BY_VERSION[version]) {
      if (migration.dropBareCopies) {
        const dropped = dropBareCopies(nodes, migration)
        nodes = dropped.nodes
        changed = changed || dropped.changed
      }
      const result = runStructuralMigration(nodes, migration, builtInSummary, topicSubdivisions, log)
      nodes = result.nodes
      changed = changed || result.changed
    }
  }
  return { nodes, changed }
}

export const LATEST_LABEL_MIGRATION_VERSION = Math.max(...Object.keys(LABEL_MIGRATIONS_BY_VERSION).map(Number))

// topicSubdivisions is as for applyStructuralMigrations. A renamed node is
// relabelled in place, even beside a sibling that already has the new label.
export const applyLabelMigrations = (mapNodes, topicSubdivisions = {}) => {
  if (!Array.isArray(mapNodes)) return { nodes: [], changed: false }
  const roots = mapNodes.filter(isRoot)
  const applied = Math.max(0, ...roots.map((root) => Number(root.labelMigrationVersion) || 0))
  if (roots.length === 0 || applied >= LATEST_LABEL_MIGRATION_VERSION) return { nodes: mapNodes, changed: false }

  const pending = Object.keys(LABEL_MIGRATIONS_BY_VERSION)
    .map(Number)
    .filter((version) => version > applied)
    .sort((a, b) => a - b)
    .map((version) => LABEL_MIGRATIONS_BY_VERSION[version])
  // A version is a map of old label to new, or a function of the label.
  const renameOf = (renames, label) => (typeof renames === 'function' ? renames(label) : renames[label]) || label
  const migrate = (label) => pending.reduce((current, renames) => renameOf(renames, current), label)
  // A rename that only re-spaces the date range applies wherever the node is.
  const belongsUnder = (label, parentLabel, oldLabel) => {
    if (label === spaceDateRange(oldLabel)) return true
    const home = LABEL_MIGRATION_PARENTS[label]
    return home ? home.parent === parentLabel : (topicSubdivisions[parentLabel] || []).includes(label)
  }

  // Walk down from the roots, so a parent's new label is known before its children.
  const childrenByParent = buildChildrenByParent(mapNodes)
  const labelAfter = new Map()
  const renames = new Map()
  const queue = [...roots]
  const seen = new Set()
  while (queue.length > 0) {
    const node = queue.shift()
    if (seen.has(node.id)) continue
    seen.add(node.id)
    labelAfter.set(node.id, node.label)
    const label = migrate(node.label)
    const parentLabel = labelAfter.get(node.parentId)
    const allowed = isBuiltIn(node) || (LABEL_MIGRATION_PARENTS[label]?.custom && !node.isPersonal)
    if (label !== node.label && allowed && parentLabel !== undefined && belongsUnder(label, parentLabel, node.label)) {
      labelAfter.set(node.id, label)
      renames.set(node.id, label)
    }
    queue.push(...(childrenByParent.get(node.id) || []))
  }

  // Built-in children the owner took out stay out under their re-spaced labels.
  const respaces = pending.includes(spaceDateRange)
  const nodes = mapNodes.map((node) => {
    if (isRoot(node)) return { ...node, labelMigrationVersion: LATEST_LABEL_MIGRATION_VERSION }
    let migrated = renames.has(node.id) ? { ...node, label: renames.get(node.id) } : node
    if (respaces && (node.excludedChildLabels || []).some((label) => spaceDateRange(label) !== label)) {
      migrated = { ...migrated, excludedChildLabels: node.excludedChildLabels.map(spaceDateRange) }
    }
    return migrated
  })
  return { nodes, changed: true }
}

export const applySummaryMigrations = (mapNodes) => {
  if (!Array.isArray(mapNodes)) return { nodes: [], changed: false }

  const migrations = Object.keys(SUMMARY_MIGRATIONS_BY_VERSION)
    .map((version) => Number(version))
    .sort((a, b) => a - b)
    .flatMap((version) => SUMMARY_MIGRATIONS_BY_VERSION[version])

  let changed = false
  const nodes = mapNodes.map((node) => {
    let summary = node.summary
    for (const { label, from, to } of migrations) {
      if (node.label === label && summary === from) summary = to
    }
    if (summary === node.summary) return node
    changed = true
    return { ...node, summary }
  })
  return { nodes: changed ? nodes : mapNodes, changed }
}

// Merges the custom node `source` into `target` with mergeNode. Its children
// take its place among the target's children, in their own order, when the
// source, they and those siblings are all ordered.
const mergeCustomNode = (mapNodes, source, target, takeSummary) => {
  let nodes = mapNodes
  if (takeSummary && source.summary && source.summary !== target.summary) {
    const earlier = target.summary ? [{ id: `replaced-summary-${target.id}`, text: `Earlier summary: ${target.summary}`, level: 0 }] : []
    const notes = mergeNotes(target.notes, earlier)
    nodes = nodes.map((node) => (node.id === target.id ? { ...node, summary: source.summary, notes } : node))
  }
  const siblings = nodes.filter((node) => node.parentId === target.id && node.id !== source.id)
  const children = nodes.filter((node) => node.parentId === source.id)
  nodes = mergeNode(nodes, source.id, target.id, () => '')

  const ordered = (list) => list.every((node) => Number.isInteger(node.order))
  if (!Number.isInteger(source.order) || !ordered(siblings) || !ordered(children)) return nodes
  const childIds = new Set(children.map((node) => node.id))
  const movedIds = new Set(nodes.filter((node) => node.parentId === target.id && childIds.has(node.id)).map((node) => node.id))
  if (movedIds.size === 0) return nodes
  const byOrder = (a, b) => a.order - b.order
  const sequence = [
    ...siblings.filter((node) => node.order < source.order).sort(byOrder),
    ...children.filter((node) => movedIds.has(node.id)).sort(byOrder),
    ...siblings.filter((node) => node.order >= source.order).sort(byOrder),
  ]
  const orderOf = new Map(sequence.map((node, index) => [node.id, index]))
  return nodes.map((node) => (orderOf.has(node.id) ? { ...node, order: orderOf.get(node.id) } : node))
}

// builtInSummary is as for applyStructuralMigrations.
export const applyNodeEdits = (mapNodes, builtInSummary = () => '') => {
  if (!Array.isArray(mapNodes)) return { nodes: [], changed: false }

  const edits = Object.keys(NODE_EDITS_BY_VERSION)
    .map((version) => Number(version))
    .sort((a, b) => a - b)
    .flatMap((version) => NODE_EDITS_BY_VERSION[version])

  let nodes = mapNodes
  const unedited = ({ id, label, summary }) => {
    const node = nodes.find((n) => n.id === id)
    return node && node.isCustom === true && node.label === label && (summary === undefined || (node.summary || '') === summary) ? node : null
  }
  const takePlaceOf = (node, other) => {
    const moved = withoutOrder({ ...node, label: other.label })
    return 'order' in other ? { ...moved, order: other.order } : moved
  }
  for (const edit of edits) {
    if (edit.markCustom) {
      const node = nodes.find((n) => n.id === edit.id && n.label === edit.label && !n.isCustom)
      if (!node) continue
      const summary = node.summary || builtInSummary(node.label)
      const marked = summary ? { ...node, isCustom: true, summary } : { ...node, isCustom: true }
      nodes = nodes.map((n) => (n.id === node.id ? marked : n))
      continue
    }
    if (edit.mergeInto) {
      const node = unedited(edit)
      const target = node && nodes.find((n) => n.id === edit.mergeInto.id && n.label === edit.mergeInto.label)
      if (target) nodes = mergeCustomNode(nodes, node, target, edit.takeSummary)
      continue
    }
    const updates = new Map()
    if (edit.swap) {
      const [a, b] = edit.swap.map(unedited)
      if (!a || !b) continue
      updates.set(a.id, takePlaceOf(a, b))
      updates.set(b.id, takePlaceOf(b, a))
    } else {
      const node = unedited(edit)
      if (!node) continue
      updates.set(node.id, { ...node, ...edit.set })
    }
    nodes = nodes.map((node) => updates.get(node.id) || node)
  }
  return { nodes, changed: nodes !== mapNodes }
}

// Drops the stale built-in children `staleIds` together with their subtrees,
// so no descendant is left behind without a parent. A child whose subtree
// holds a custom or Personal node or a note becomes custom and stays put
// instead, keeping the summary it showed, so nothing the owner wrote is lost.
// So does a stored summary that differs from the built-in one (the owner wrote
// or edited it); a stored copy of the built-in summary does not keep it.
export const dropStaleChildren = (mapNodes, staleIds, builtInSummary = () => '') => {
  const byId = new Map(mapNodes.map((node) => [node.id, node]))
  const childrenByParent = buildChildrenByParent(mapNodes)
  const removed = new Set()
  const kept = new Set()
  for (const id of staleIds) {
    if (!byId.has(id) || removed.has(id)) continue
    const ids = subtreeIds(childrenByParent, id)
    const nodesInSubtree = ids.map((subtreeId) => byId.get(subtreeId))
    if (nodesInSubtree.some((node) => holdsOwnerContentBesides(node, [builtInSummary(node.label)]))) kept.add(id)
    else for (const subtreeId of ids) removed.add(subtreeId)
  }
  if (removed.size === 0 && kept.size === 0) return { nodes: mapNodes, changed: false }
  const nodes = mapNodes
    .filter((node) => !removed.has(node.id))
    .map((node) => {
      if (!kept.has(node.id)) return node
      const summary = node.summary || builtInSummary(node.label)
      return summary ? { ...node, isCustom: true, summary } : { ...node, isCustom: true }
    })
  return { nodes, changed: true }
}

// Remove stale predefined children: for any node with known subdivisions,
// drop predefined children whose labels are not in the expected set, with
// dropStaleChildren. addChildren recreates correct children on first expand.
// A copy of a structurally migrated or refiled label is never dropped: if its
// home could not be stored (the owner deleted a level of it), it stays put.
export const removeStalePredefinedChildren = (mapNodes, topicSubdivisions, builtInSummary = () => '') => {
  const childrenByParent = buildChildrenByParent(mapNodes)
  const migratedLabels = new Set(Object.values(STRUCTURAL_MIGRATIONS_BY_VERSION).flat()
    .flatMap(({ label, refile }) => (refile ? refile.map((path) => path.at(-1)) : [label]))
    .filter(Boolean))

  const staleIds = []
  for (const node of mapNodes) {
    const expected = topicSubdivisions[node.label]
    if (!expected || expected.length === 0) continue
    for (const child of childrenByParent.get(node.id) || []) {
      if (!child.isCustom && !expected.includes(child.label) && !migratedLabels.has(child.label)) staleIds.push(child.id)
    }
  }
  return dropStaleChildren(mapNodes, staleIds, builtInSummary)
}
