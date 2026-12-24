import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Zero-dependency SHA-256 Merkle Tree & Anti-Entropy Sync Engine.
 *
 * <p>Uses RFC 6962-style domain separation ({@code 0x00} for leaves, {@code 0x01} for internal
 * nodes) to prevent second-preimage attacks. Entries are canonically sorted by key so replicas
 * with identical key-value sets produce identical root hashes regardless of insertion order.
 */
public final class MerkleTree {

    private static final byte LEAF_DOMAIN = 0x00;
    private static final byte NODE_DOMAIN = 0x01;
    private static final String EMPTY_ROOT = sha256Hex(new byte[] { NODE_DOMAIN });

    public enum Direction {
        LEFT,
        RIGHT
    }

    public record Entry(String key, String value) implements Comparable<Entry> {
        public Entry {
            Objects.requireNonNull(key, "key must not be null");
            Objects.requireNonNull(value, "value must not be null");
        }

        @Override
        public int compareTo(Entry other) {
            return this.key.compareTo(other.key);
        }
    }

    public record ProofStep(Direction siblingDirection, String siblingHash) {
        public ProofStep {
            Objects.requireNonNull(siblingDirection, "siblingDirection must not be null");
            Objects.requireNonNull(siblingHash, "siblingHash must not be null");
        }
    }

    public record Proof(String key, String valueHash, String rootHash, List<ProofStep> steps) {
        public Proof {
            steps = List.copyOf(steps);
        }
    }

    public record DiffResult(
            boolean identical,
            List<String> modifiedKeys,
            List<String> addedKeys,
            List<String> removedKeys,
            int nodesCompared,
            int subtreesSkipped,
            int leafEntriesScanned,
            int totalLocalEntries,
            int totalRemoteEntries) {

        public double bandwidthSavedPercent() {
            int naive = Math.max(1, totalLocalEntries + totalRemoteEntries);
            int exchanged = nodesCompared;
            double saved = (1.0 - (double) exchanged / naive) * 100.0;
            return Math.max(0.0, Math.round(saved * 100.0) / 100.0);
        }

        public int totalDivergentKeys() {
            return modifiedKeys.size() + addedKeys.size() + removedKeys.size();
        }
    }

    static final class Node {
        final String hash;
        final String minKey;
        final String maxKey;
        final int leafCount;
        final Entry entry; // non-null only for leaf nodes
        final Node left;
        final Node right;

        Node(Entry entry, String hash) {
            this.entry = entry;
            this.hash = hash;
            this.minKey = entry.key();
            this.maxKey = entry.key();
            this.leafCount = 1;
            this.left = null;
            this.right = null;
        }

        Node(Node left, Node right, String hash) {
            this.entry = null;
            this.left = left;
            this.right = right;
            this.hash = hash;
            this.minKey = left.minKey;
            this.maxKey = right != null ? right.maxKey : left.maxKey;
            this.leafCount = left.leafCount + (right != null ? right.leafCount : 0);
        }

        boolean isLeaf() {
            return entry != null;
        }
    }

    private final List<Entry> entries;
    private final Map<String, Integer> keyIndex;
    private final Node root;
    private final List<List<Node>> levels; // level 0 = leaves, last level = [root]

    private MerkleTree(List<Entry> sortedEntries) {
        this.entries = List.copyOf(sortedEntries);
        Map<String, Integer> idx = new LinkedHashMap<>();
        for (int i = 0; i < this.entries.size(); i++) {
            idx.put(this.entries.get(i).key(), i);
        }
        this.keyIndex = Collections.unmodifiableMap(idx);

        if (this.entries.isEmpty()) {
            this.root = null;
            this.levels = List.of();
        } else {
            List<List<Node>> builtLevels = new ArrayList<>();
            List<Node> current = new ArrayList<>(this.entries.size());
            for (Entry e : this.entries) {
                current.add(new Node(e, hashLeaf(e.key(), e.value())));
            }
            builtLevels.add(Collections.unmodifiableList(current));

            while (current.size() > 1) {
                List<Node> next = new ArrayList<>((current.size() + 1) / 2);
                for (int i = 0; i < current.size(); i += 2) {
                    Node left = current.get(i);
                    if (i + 1 < current.size()) {
                        Node right = current.get(i + 1);
                        next.add(new Node(left, right, hashInternal(left.hash, right.hash)));
                    } else {
                        // Promote odd trailing node directly so no duplicate leaf hashes are forged.
                        next.add(left);
                    }
                }
                builtLevels.add(Collections.unmodifiableList(next));
                current = next;
            }
            this.levels = Collections.unmodifiableList(builtLevels);
            this.root = current.get(0);
        }
    }

    /** Builds a canonical Merkle tree from a key-value map. */
    public static MerkleTree fromMap(Map<String, String> data) {
        Objects.requireNonNull(data, "data must not be null");
        TreeMap<String, String> sorted = new TreeMap<>(data);
        List<Entry> list = new ArrayList<>(sorted.size());
        for (Map.Entry<String, String> e : sorted.entrySet()) {
            list.add(new Entry(e.getKey(), e.getValue()));
        }
        return new MerkleTree(list);
    }

    /** Builds a canonical Merkle tree from a list of entries (last write wins on duplicate keys). */
    public static MerkleTree fromEntries(List<Entry> rawEntries) {
        Objects.requireNonNull(rawEntries, "rawEntries must not be null");
        TreeMap<String, String> sorted = new TreeMap<>();
        for (Entry e : rawEntries) {
            Objects.requireNonNull(e, "entry must not be null");
            sorted.put(e.key(), e.value());
        }
        return fromMap(sorted);
    }

    public boolean isEmpty() {
        return entries.isEmpty();
    }

    public int size() {
        return entries.size();
    }

    public int height() {
        return levels.size();
    }

    public String rootHash() {
        return root == null ? EMPTY_ROOT : root.hash;
    }

    public List<Entry> entries() {
        return entries;
    }

    public boolean containsKey(String key) {
        return keyIndex.containsKey(key);
    }

    /**
     * Generates a compact Merkle inclusion proof for the given key.
     *
     * @throws IllegalArgumentException if the key is not present in this tree
     */
    public Proof generateProof(String key) {
        Objects.requireNonNull(key, "key must not be null");
        Integer indexObj = keyIndex.get(key);
        if (indexObj == null) {
            throw new IllegalArgumentException("Key not found in MerkleTree: " + key);
        }
        int idx = indexObj;
        Entry target = entries.get(idx);
        List<ProofStep> steps = new ArrayList<>();

        for (int levelIdx = 0; levelIdx < levels.size() - 1; levelIdx++) {
            List<Node> level = levels.get(levelIdx);
            boolean isRight = (idx % 2 == 1);
            int siblingIdx = isRight ? idx - 1 : idx + 1;
            if (siblingIdx < level.size()) {
                Direction dir = isRight ? Direction.LEFT : Direction.RIGHT;
                steps.add(new ProofStep(dir, level.get(siblingIdx).hash));
            }
            idx /= 2;
        }

        return new Proof(target.key(), hashLeaf(target.key(), target.value()), rootHash(), steps);
    }

    /** Verifies a Merkle inclusion proof against an expected root hash and key-value pair. */
    public static boolean verifyProof(String key, String value, Proof proof, String expectedRootHash) {
        if (key == null || value == null || proof == null || expectedRootHash == null) {
            return false;
        }
        if (!key.equals(proof.key())) {
            return false;
        }
        String computedLeaf = hashLeaf(key, value);
        if (!computedLeaf.equals(proof.valueHash())) {
            return false;
        }
        String current = computedLeaf;
        for (ProofStep step : proof.steps()) {
            if (step.siblingDirection() == Direction.LEFT) {
                current = hashInternal(step.siblingHash(), current);
            } else {
                current = hashInternal(current, step.siblingHash());
            }
        }
        return current.equals(expectedRootHash);
    }

    /**
     * Performs anti-entropy diffing between {@code this} (local) and {@code remote}.
     *
     * <p>Skips identical subtrees in O(1) whenever both subtrees share exact key bounds, leaf count,
     * and root hash. When structural shifts occur (e.g., key insertions/deletions), only divergent
     * or misaligned subtrees are expanded to pinpoint exact added, removed, and modified keys.
     */
    public DiffResult diff(MerkleTree remote) {
        Objects.requireNonNull(remote, "remote must not be null");
        if (this.isEmpty() && remote.isEmpty()) {
            return new DiffResult(true, List.of(), List.of(), List.of(), 1, 1, 0, 0, 0);
        }
        if (this.isEmpty()) {
            List<String> added = remote.entries.stream().map(Entry::key).toList();
            return new DiffResult(false, List.of(), added, List.of(), 1, 0, remote.size(), 0, remote.size());
        }
        if (remote.isEmpty()) {
            List<String> removed = this.entries.stream().map(Entry::key).toList();
            return new DiffResult(false, List.of(), List.of(), removed, 1, 0, this.size(), this.size(), 0);
        }

        DiffCounter counter = new DiffCounter();
        TreeMap<String, String> localDivergent = new TreeMap<>();
        TreeMap<String, String> remoteDivergent = new TreeMap<>();

        diffNodes(this.root, remote.root, counter, localDivergent, remoteDivergent);

        Set<String> allKeys = new TreeSet<>(localDivergent.keySet());
        allKeys.addAll(remoteDivergent.keySet());

        List<String> modified = new ArrayList<>();
        List<String> added = new ArrayList<>();
        List<String> removed = new ArrayList<>();

        for (String k : allKeys) {
            String lv = localDivergent.get(k);
            String rv = remoteDivergent.get(k);
            if (lv != null && rv != null) {
                if (!lv.equals(rv)) {
                    modified.add(k);
                }
            } else if (lv == null) {
                added.add(k);
            } else {
                removed.add(k);
            }
        }

        boolean identical = modified.isEmpty() && added.isEmpty() && removed.isEmpty();
        return new DiffResult(
                identical,
                Collections.unmodifiableList(modified),
                Collections.unmodifiableList(added),
                Collections.unmodifiableList(removed),
                counter.nodesCompared,
                counter.subtreesSkipped,
                counter.leafEntriesScanned,
                this.size(),
                remote.size());
    }

    private static void diffNodes(
            Node local,
            Node remote,
            DiffCounter counter,
            TreeMap<String, String> localDivergent,
            TreeMap<String, String> remoteDivergent) {
        counter.nodesCompared++;

        if (local.hash.equals(remote.hash)
                && local.leafCount == remote.leafCount
                && local.minKey.equals(remote.minKey)
                && local.maxKey.equals(remote.maxKey)) {
            counter.subtreesSkipped++;
            return;
        }

        // Same key-range shape and both are internal nodes: descend pair-wise to skip clean halves.
        if (!local.isLeaf() && !remote.isLeaf()
                && local.leafCount == remote.leafCount
                && sameBounds(local.left, remote.left)
                && sameBounds(local.right, remote.right)) {
            diffNodes(local.left, remote.left, counter, localDivergent, remoteDivergent);
            if (local.right != null && remote.right != null) {
                diffNodes(local.right, remote.right, counter, localDivergent, remoteDivergent);
            }
            return;
        }

        // Structural mismatch (e.g., insertions/deletions shifted tree boundaries):
        // collect leaves in only the divergent subtrees that could overlap.
        if (local.isLeaf() && remote.isLeaf()) {
            counter.leafEntriesScanned += 2;
            localDivergent.put(local.entry.key(), local.entry.value());
            remoteDivergent.put(remote.entry.key(), remote.entry.value());
            return;
        }

        if (!local.isLeaf() && !remote.isLeaf()) {
            // Try descending if one side's child range is completely disjoint from the other node,
            // otherwise fall back to scanning only the misaligned subtree leaves.
            List<Node> localChildren = childrenOf(local);
            List<Node> remoteChildren = childrenOf(remote);
            if (localChildren.size() == 2 && remoteChildren.size() == 2) {
                // Check if left-left or right-right subtrees happen to match identically despite shifts.
                boolean leftMatched = sameSubtree(localChildren.get(0), remoteChildren.get(0));
                boolean rightMatched = sameSubtree(localChildren.get(1), remoteChildren.get(1));
                if (leftMatched) {
                    counter.nodesCompared++;
                    counter.subtreesSkipped++;
                    diffNodes(localChildren.get(1), remoteChildren.get(1), counter, localDivergent, remoteDivergent);
                    return;
                }
                if (rightMatched) {
                    counter.nodesCompared++;
                    counter.subtreesSkipped++;
                    diffNodes(localChildren.get(0), remoteChildren.get(0), counter, localDivergent, remoteDivergent);
                    return;
                }
            }
        }

        collectLeaves(local, localDivergent, counter);
        collectLeaves(remote, remoteDivergent, counter);
    }

    private static boolean sameBounds(Node a, Node b) {
        if (a == null && b == null) {
            return true;
        }
        if (a == null || b == null) {
            return false;
        }
        return a.leafCount == b.leafCount
                && a.minKey.equals(b.minKey)
                && a.maxKey.equals(b.maxKey);
    }

    private static boolean sameSubtree(Node a, Node b) {
        return a != null && b != null
                && a.hash.equals(b.hash)
                && a.leafCount == b.leafCount
                && a.minKey.equals(b.minKey)
                && a.maxKey.equals(b.maxKey);
    }

    private static List<Node> childrenOf(Node n) {
        List<Node> list = new ArrayList<>(2);
        if (n.left != null) {
            list.add(n.left);
        }
        if (n.right != null) {
            list.add(n.right);
        }
        return list;
    }

    private static void collectLeaves(Node node, TreeMap<String, String> out, DiffCounter counter) {
        if (node == null) {
            return;
        }
        if (node.isLeaf()) {
            counter.leafEntriesScanned++;
            out.put(node.entry.key(), node.entry.value());
            return;
        }
        collectLeaves(node.left, out, counter);
        collectLeaves(node.right, out, counter);
    }

    private static final class DiffCounter {
        int nodesCompared = 0;
        int subtreesSkipped = 0;
        int leafEntriesScanned = 0;
    }

    /** Renders an ASCII diagram of the tree, optionally marking hashes that differ from a peer. */
    public String renderAsciiTree(Set<String> highlightHashes) {
        if (root == null) {
            return "(empty MerkleTree, root=" + shortHash(EMPTY_ROOT) + ")";
        }
        StringBuilder sb = new StringBuilder();
        Set<String> highlights = highlightHashes == null ? Set.of() : highlightHashes;
        renderNode(root, "", true, true, highlights, sb);
        return sb.toString();
    }

    public String renderAsciiTree() {
        return renderAsciiTree(Set.of());
    }

    /** Returns all node hashes in this tree not present in {@code other}, useful for highlighting diffs. */
    public Set<String> divergentHashesAgainst(MerkleTree other) {
        Set<String> otherHashes = new TreeSet<>();
        collectAllHashes(other.root, otherHashes);
        Set<String> diff = new TreeSet<>();
        collectMissingHashes(this.root, otherHashes, diff);
        return diff;
    }

    private static void collectAllHashes(Node n, Set<String> out) {
        if (n == null) {
            return;
        }
        out.add(n.hash);
        collectAllHashes(n.left, out);
        collectAllHashes(n.right, out);
    }

    private static void collectMissingHashes(Node n, Set<String> known, Set<String> missing) {
        if (n == null) {
            return;
        }
        if (!known.contains(n.hash)) {
            missing.add(n.hash);
        }
        collectMissingHashes(n.left, known, missing);
        collectMissingHashes(n.right, known, missing);
    }

    private static void renderNode(
            Node node,
            String prefix,
            boolean isTail,
            boolean isRoot,
            Set<String> highlights,
            StringBuilder sb) {
        String connector = isRoot ? "" : (isTail ? "`-- " : "|-- ");
        String marker = highlights.contains(node.hash) ? " *DIFF*" : "";
        if (node.isLeaf()) {
            sb.append(prefix)
              .append(connector)
              .append("[LEAF] ")
              .append(node.entry.key())
              .append("=")
              .append(truncate(node.entry.value(), 18))
              .append(" (")
              .append(shortHash(node.hash))
              .append(")")
              .append(marker)
              .append(System.lineSeparator());
            return;
        }

        String label = isRoot ? "[ROOT]" : "[NODE]";
        sb.append(prefix)
          .append(connector)
          .append(label)
          .append(" ")
          .append(shortHash(node.hash))
          .append(" [")
          .append(node.minKey)
          .append("..")
          .append(node.maxKey)
          .append(", n=")
          .append(node.leafCount)
          .append("]")
          .append(marker)
          .append(System.lineSeparator());

        String childPrefix = isRoot ? "" : prefix + (isTail ? "    " : "|   ");
        if (node.left != null && node.right != null) {
            renderNode(node.left, childPrefix, false, false, highlights, sb);
            renderNode(node.right, childPrefix, true, false, highlights, sb);
        } else if (node.left != null) {
            renderNode(node.left, childPrefix, true, false, highlights, sb);
        }
    }

    public static String shortHash(String hex) {
        if (hex == null || hex.length() <= 10) {
            return String.valueOf(hex);
        }
        return hex.substring(0, 10);
    }

    public static String hashLeaf(String key, String value) {
        byte[] keyBytes = key.getBytes(StandardCharsets.UTF_8);
        byte[] valBytes = value.getBytes(StandardCharsets.UTF_8);
        byte[] payload = new byte[1 + 4 + keyBytes.length + valBytes.length];
        payload[0] = LEAF_DOMAIN;
        payload[1] = (byte) (keyBytes.length >>> 24);
        payload[2] = (byte) (keyBytes.length >>> 16);
        payload[3] = (byte) (keyBytes.length >>> 8);
        payload[4] = (byte) keyBytes.length;
        System.arraycopy(keyBytes, 0, payload, 5, keyBytes.length);
        System.arraycopy(valBytes, 0, payload, 5 + keyBytes.length, valBytes.length);
        return sha256Hex(payload);
    }

    public static String hashInternal(String leftHex, String rightHex) {
        byte[] leftBytes = hexToBytes(leftHex);
        byte[] rightBytes = hexToBytes(rightHex);
        byte[] payload = new byte[1 + leftBytes.length + rightBytes.length];
        payload[0] = NODE_DOMAIN;
        System.arraycopy(leftBytes, 0, payload, 1, leftBytes.length);
        System.arraycopy(rightBytes, 0, payload, 1 + leftBytes.length, rightBytes.length);
        return sha256Hex(payload);
    }

    private static String sha256Hex(byte[] bytes) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(bytes);
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(Character.forDigit((b >>> 4) & 0xF, 16));
                hex.append(Character.forDigit(b & 0xF, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 not available", e);
        }
    }

    private static byte[] hexToBytes(String hex) {
        int len = hex.length();
        byte[] out = new byte[len / 2];
        for (int i = 0; i < len; i += 2) {
            int hi = Character.digit(hex.charAt(i), 16);
            int lo = Character.digit(hex.charAt(i + 1), 16);
            if (hi < 0 || lo < 0) {
                throw new IllegalArgumentException("Invalid hex hash: " + hex);
            }
            out[i / 2] = (byte) ((hi << 4) | lo);
        }
        return out;
    }

    private static String truncate(String value, int maxLen) {
        if (value.length() <= maxLen) {
            return value;
        }
        return value.substring(0, maxLen - 3) + "...";
    }
}
