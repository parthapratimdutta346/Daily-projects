import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.TreeMap;

/**
 * Canonical, zero-dependency Binary Radix Merkle Tree over key-value entries.
 *
 * <p>Keys are positioned by their 256-bit {@code SHA-256(key)} digest in a compressed binary
 * radix trie. This guarantees:
 * <ul>
 *   <li>Insertion-order-independent canonical root hashes.</li>
 *   <li>Domain-separated leaf ({@code 0x00}) and internal ({@code 0x01}) SHA-256 hashing.</li>
 *   <li>Compact {@code O(log N)} inclusion proofs verifiable without the full dataset.</li>
 *   <li>Top-down anti-entropy subtree diffing in {@code O(k log N)} hash comparisons even
 *       across key additions and removals.</li>
 * </ul>
 */
public final class MerkleTree {

    private static final byte LEAF_DOMAIN = 0x00;
    private static final byte BRANCH_DOMAIN = 0x01;
    private static final int DIGEST_BITS = 256;
    private static final HexFormat HEX = HexFormat.of();

    public enum Side {
        LEFT,
        RIGHT
    }

    public enum DiffType {
        ADDED,
        REMOVED,
        MODIFIED
    }

    public record DiffEntry(DiffType type, String key, String leftValue, String rightValue) {}

    public record DiffReport(
            String leftRoot,
            String rightRoot,
            int leftCount,
            int rightCount,
            int hashComparisons,
            int subtreesSkipped,
            List<DiffEntry> entries) {

        public boolean isIdentical() {
            return entries.isEmpty();
        }

        public double comparisonSavingsPercent() {
            int fullScanCost = leftCount + rightCount;
            if (fullScanCost == 0) {
                return 0.0;
            }
            double saved = Math.max(0.0, 1.0 - ((double) hashComparisons / fullScanCost));
            return saved * 100.0;
        }
    }

    public record ProofStep(int splitBit, Side siblingSide, String siblingHashHex) {}

    public record InclusionProof(
            String key, String value, String rootHashHex, List<ProofStep> steps) {}

    private sealed interface Node permits LeafNode, BranchNode {
        byte[] hash();

        byte[] sampleDigest();

        int prefixLen();

        int size();
    }

    private record LeafNode(
            String key, String value, byte[] keyDigest, byte[] hash) implements Node {
        @Override
        public byte[] sampleDigest() {
            return keyDigest;
        }

        @Override
        public int prefixLen() {
            return DIGEST_BITS;
        }

        @Override
        public int size() {
            return 1;
        }
    }

    private record BranchNode(
            int splitBit, Node left, Node right, byte[] sampleDigest, byte[] hash, int size)
            implements Node {
        @Override
        public int prefixLen() {
            return splitBit;
        }
    }

    private static final byte[] EMPTY_ROOT_HASH = sha256(new byte[0]);

    private final Node root;
    private final Map<String, String> entries;

    private MerkleTree(Node root, Map<String, String> entries) {
        this.root = root;
        this.entries = Collections.unmodifiableMap(new TreeMap<>(entries));
    }

    public static MerkleTree empty() {
        return new MerkleTree(null, Map.of());
    }

    public static MerkleTree fromMap(Map<String, String> entries) {
        Objects.requireNonNull(entries, "entries must not be null");
        if (entries.isEmpty()) {
            return empty();
        }

        List<LeafNode> leaves = new ArrayList<>(entries.size());
        TreeMap<String, String> sortedCopy = new TreeMap<>();
        for (Map.Entry<String, String> entry : entries.entrySet()) {
            String key = Objects.requireNonNull(entry.getKey(), "key must not be null");
            String value = Objects.requireNonNull(entry.getValue(), "value must not be null");
            sortedCopy.put(key, value);
            byte[] keyDigest = sha256(key.getBytes(StandardCharsets.UTF_8));
            byte[] leafHash = computeLeafHash(key, value);
            leaves.add(new LeafNode(key, value, keyDigest, leafHash));
        }

        leaves.sort(MerkleTree::compareDigests);
        Node root = buildCompressedTrie(leaves, 0, leaves.size());
        return new MerkleTree(root, sortedCopy);
    }

    private static Node buildCompressedTrie(List<LeafNode> leaves, int start, int end) {
        int count = end - start;
        if (count == 1) {
            return leaves.get(start);
        }

        byte[] first = leaves.get(start).keyDigest();
        byte[] last = leaves.get(end - 1).keyDigest();
        int splitBit = firstDiffBit(first, last, DIGEST_BITS);
        if (splitBit < 0) {
            throw new IllegalStateException("Unexpected SHA-256 key digest collision");
        }

        int mid = partitionByBit(leaves, start, end, splitBit);
        Node left = buildCompressedTrie(leaves, start, mid);
        Node right = buildCompressedTrie(leaves, mid, end);
        byte[] hash = computeBranchHash(splitBit, left.hash(), right.hash());
        return new BranchNode(splitBit, left, right, left.sampleDigest(), hash, count);
    }

    private static int partitionByBit(List<LeafNode> leaves, int start, int end, int bitIndex) {
        int lo = start;
        int hi = end;
        while (lo < hi) {
            int mid = (lo + hi) >>> 1;
            if (getBit(leaves.get(mid).keyDigest(), bitIndex) == 0) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        return lo;
    }

    public boolean isEmpty() {
        return root == null;
    }

    public int size() {
        return root == null ? 0 : root.size();
    }

    public byte[] rootHash() {
        return root == null ? EMPTY_ROOT_HASH.clone() : root.hash().clone();
    }

    public String rootHashHex() {
        return HEX.formatHex(root == null ? EMPTY_ROOT_HASH : root.hash());
    }

    public Map<String, String> entries() {
        return entries;
    }

    public Optional<String> get(String key) {
        Objects.requireNonNull(key, "key must not be null");
        return Optional.ofNullable(entries.get(key));
    }

    /**
     * Generates an inclusion proof for {@code key} if present in this tree.
     */
    public Optional<InclusionProof> generateProof(String key) {
        Objects.requireNonNull(key, "key must not be null");
        if (root == null || !entries.containsKey(key)) {
            return Optional.empty();
        }
        byte[] targetDigest = sha256(key.getBytes(StandardCharsets.UTF_8));
        List<ProofStep> topDownSteps = new ArrayList<>();
        Node current = root;

        while (current instanceof BranchNode branch) {
            int bit = getBit(targetDigest, branch.splitBit());
            if (bit == 0) {
                topDownSteps.add(
                        new ProofStep(branch.splitBit(), Side.RIGHT, HEX.formatHex(branch.right().hash())));
                current = branch.left();
            } else {
                topDownSteps.add(
                        new ProofStep(branch.splitBit(), Side.LEFT, HEX.formatHex(branch.left().hash())));
                current = branch.right();
            }
        }

        if (!(current instanceof LeafNode leaf) || !leaf.key().equals(key)) {
            return Optional.empty();
        }

        Collections.reverse(topDownSteps);
        return Optional.of(new InclusionProof(key, leaf.value(), rootHashHex(), topDownSteps));
    }

    /**
     * Independently verifies an {@link InclusionProof} against its embedded root hash.
     */
    public static boolean verifyProof(InclusionProof proof) {
        Objects.requireNonNull(proof, "proof must not be null");
        if (proof.key() == null || proof.value() == null || proof.rootHashHex() == null) {
            return false;
        }
        byte[] expectedRoot;
        try {
            expectedRoot = HEX.parseHex(proof.rootHashHex());
        } catch (IllegalArgumentException e) {
            return false;
        }

        byte[] keyDigest = sha256(proof.key().getBytes(StandardCharsets.UTF_8));
        byte[] currentHash = computeLeafHash(proof.key(), proof.value());
        int prevBit = DIGEST_BITS;

        for (ProofStep step : proof.steps()) {
            if (step.splitBit() < 0 || step.splitBit() >= prevBit) {
                return false;
            }
            byte[] siblingHash;
            try {
                siblingHash = HEX.parseHex(step.siblingHashHex());
            } catch (IllegalArgumentException e) {
                return false;
            }
            if (siblingHash.length != 32) {
                return false;
            }

            int expectedSelfBit = getBit(keyDigest, step.splitBit());
            if (step.siblingSide() == Side.RIGHT) {
                if (expectedSelfBit != 0) {
                    return false;
                }
                currentHash = computeBranchHash(step.splitBit(), currentHash, siblingHash);
            } else {
                if (expectedSelfBit != 1) {
                    return false;
                }
                currentHash = computeBranchHash(step.splitBit(), siblingHash, currentHash);
            }
            prevBit = step.splitBit();
        }

        return MessageDigest.isEqual(currentHash, expectedRoot);
    }

    /**
     * Computes a top-down anti-entropy diff from {@code this} (left/local) to {@code other}
     * (right/remote), skipping identical subtrees in {@code O(1)} hash comparisons.
     */
    public DiffReport diff(MerkleTree other) {
        Objects.requireNonNull(other, "other tree must not be null");
        List<DiffEntry> diffEntries = new ArrayList<>();
        DiffStats stats = new DiffStats();

        if (this.root == null && other.root == null) {
            stats.hashComparisons = 1;
        } else if (this.root == null) {
            stats.hashComparisons = 1;
            collectSubtree(other.root, DiffType.ADDED, diffEntries);
        } else if (other.root == null) {
            stats.hashComparisons = 1;
            collectSubtree(this.root, DiffType.REMOVED, diffEntries);
        } else {
            diffNodes(this.root, other.root, diffEntries, stats);
        }

        diffEntries.sort(Comparator.comparing(DiffEntry::key).thenComparing(DiffEntry::type));
        return new DiffReport(
                this.rootHashHex(),
                other.rootHashHex(),
                this.size(),
                other.size(),
                stats.hashComparisons,
                stats.subtreesSkipped,
                Collections.unmodifiableList(diffEntries));
    }

    private void diffNodes(Node left, Node right, List<DiffEntry> out, DiffStats stats) {
        stats.hashComparisons++;
        if (MessageDigest.isEqual(left.hash(), right.hash())) {
            stats.subtreesSkipped++;
            return;
        }

        int limit = Math.min(left.prefixLen(), right.prefixLen());
        int divBit = firstDiffBit(left.sampleDigest(), right.sampleDigest(), limit);
        if (divBit >= 0) {
            collectSubtree(left, DiffType.REMOVED, out);
            collectSubtree(right, DiffType.ADDED, out);
            return;
        }

        if (left instanceof LeafNode lLeaf && right instanceof LeafNode rLeaf) {
            out.add(new DiffEntry(DiffType.MODIFIED, lLeaf.key(), lLeaf.value(), rLeaf.value()));
            return;
        }

        if (left.prefixLen() < right.prefixLen()) {
            BranchNode lBranch = (BranchNode) left;
            if (getBit(right.sampleDigest(), lBranch.splitBit()) == 0) {
                collectSubtree(lBranch.right(), DiffType.REMOVED, out);
                diffNodes(lBranch.left(), right, out, stats);
            } else {
                collectSubtree(lBranch.left(), DiffType.REMOVED, out);
                diffNodes(lBranch.right(), right, out, stats);
            }
            return;
        }

        if (right.prefixLen() < left.prefixLen()) {
            BranchNode rBranch = (BranchNode) right;
            if (getBit(left.sampleDigest(), rBranch.splitBit()) == 0) {
                collectSubtree(rBranch.right(), DiffType.ADDED, out);
                diffNodes(left, rBranch.left(), out, stats);
            } else {
                collectSubtree(rBranch.left(), DiffType.ADDED, out);
                diffNodes(left, rBranch.right(), out, stats);
            }
            return;
        }

        BranchNode lBranch = (BranchNode) left;
        BranchNode rBranch = (BranchNode) right;
        diffNodes(lBranch.left(), rBranch.left(), out, stats);
        diffNodes(lBranch.right(), rBranch.right(), out, stats);
    }

    private static void collectSubtree(Node node, DiffType type, List<DiffEntry> out) {
        if (node instanceof LeafNode leaf) {
            if (type == DiffType.ADDED) {
                out.add(new DiffEntry(DiffType.ADDED, leaf.key(), null, leaf.value()));
            } else {
                out.add(new DiffEntry(DiffType.REMOVED, leaf.key(), leaf.value(), null));
            }
            return;
        }
        BranchNode branch = (BranchNode) node;
        collectSubtree(branch.left(), type, out);
        collectSubtree(branch.right(), type, out);
    }

    /**
     * Renders an ASCII diagram of this Merkle tree for terminal inspection.
     */
    public String renderAsciiTree() {
        StringBuilder sb = new StringBuilder();
        sb.append("MerkleTree(size=")
                .append(size())
                .append(", root=")
                .append(shortHex(rootHashHex()))
                .append(")\n");
        if (root == null) {
            sb.append("`-- <empty>\n");
            return sb.toString();
        }
        renderNode(root, "", true, "root", sb);
        return sb.toString();
    }

    private static void renderNode(
            Node node, String prefix, boolean isTail, String edgeLabel, StringBuilder sb) {
        sb.append(prefix).append(isTail ? "`-- " : "|-- ").append("[").append(edgeLabel).append("] ");
        String shortHash = shortHex(HEX.formatHex(node.hash()));
        if (node instanceof LeafNode leaf) {
            sb.append("LEAF #")
                    .append(shortHash)
                    .append("  ")
                    .append(leaf.key())
                    .append("=")
                    .append(leaf.value())
                    .append("\n");
            return;
        }
        BranchNode branch = (BranchNode) node;
        sb.append("BRANCH(bit=")
                .append(branch.splitBit())
                .append(", items=")
                .append(branch.size())
                .append(") #")
                .append(shortHash)
                .append("\n");
        String childPrefix = prefix + (isTail ? "    " : "|   ");
        renderNode(branch.left(), childPrefix, false, "0", sb);
        renderNode(branch.right(), childPrefix, true, "1", sb);
    }

    private static String shortHex(String hex) {
        return hex.length() <= 12 ? hex : hex.substring(0, 12);
    }

    private static byte[] computeLeafHash(String key, String value) {
        byte[] keyBytes = key.getBytes(StandardCharsets.UTF_8);
        byte[] valBytes = value.getBytes(StandardCharsets.UTF_8);
        ByteBuffer buf = ByteBuffer.allocate(1 + 4 + keyBytes.length + 4 + valBytes.length);
        buf.put(LEAF_DOMAIN);
        buf.putInt(keyBytes.length);
        buf.put(keyBytes);
        buf.putInt(valBytes.length);
        buf.put(valBytes);
        return sha256(buf.array());
    }

    private static byte[] computeBranchHash(int splitBit, byte[] leftHash, byte[] rightHash) {
        ByteBuffer buf = ByteBuffer.allocate(1 + 4 + 32 + 32);
        buf.put(BRANCH_DOMAIN);
        buf.putInt(splitBit);
        buf.put(leftHash);
        buf.put(rightHash);
        return sha256(buf.array());
    }

    static byte[] sha256(byte[] input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return md.digest(input);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private static int compareDigests(LeafNode a, LeafNode b) {
        int cmp = Arrays.compareUnsigned(a.keyDigest(), b.keyDigest());
        return cmp != 0 ? cmp : a.key().compareTo(b.key());
    }

    private static int firstDiffBit(byte[] a, byte[] b, int maxBits) {
        int fullBytes = maxBits / 8;
        for (int byteIdx = 0; byteIdx < fullBytes; byteIdx++) {
            int xor = (a[byteIdx] ^ b[byteIdx]) & 0xFF;
            if (xor != 0) {
                int leadingZeros = Integer.numberOfLeadingZeros(xor) - 24;
                int bit = byteIdx * 8 + leadingZeros;
                return bit < maxBits ? bit : -1;
            }
        }
        int remBits = maxBits % 8;
        if (remBits > 0) {
            int byteIdx = fullBytes;
            int xor = (a[byteIdx] ^ b[byteIdx]) & 0xFF;
            if (xor != 0) {
                int leadingZeros = Integer.numberOfLeadingZeros(xor) - 24;
                int bit = byteIdx * 8 + leadingZeros;
                return bit < maxBits ? bit : -1;
            }
        }
        return -1;
    }

    private static int getBit(byte[] digest, int bitIndex) {
        int byteIdx = bitIndex / 8;
        int bitInByte = 7 - (bitIndex % 8);
        return (digest[byteIdx] >>> bitInByte) & 1;
    }

    private static final class DiffStats {
        int hashComparisons;
        int subtreesSkipped;
    }
}
