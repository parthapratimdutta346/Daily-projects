import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Zero-dependency CLI for Merkle Tree inspection, anti-entropy diffing, and audit proofs.
 */
public final class Main {

    public static void main(String[] args) {
        int code = run(args, System.out, System.err);
        if (code != 0) {
            System.exit(code);
        }
    }

    public static int run(String[] args, PrintStream out, PrintStream err) {
        if (args.length == 0 || "demo".equalsIgnoreCase(args[0])) {
            runDemo(out);
            return 0;
        }

        String cmd = args[0].toLowerCase();
        return switch (cmd) {
            case "-h", "--help", "help" -> {
                printUsage(out);
                yield 0;
            }
            case "diff" -> handleDiff(args, out, err);
            case "prove" -> handleProve(args, out, err);
            case "verify" -> handleVerify(args, out, err);
            case "inspect" -> handleInspect(args, out, err);
            default -> {
                err.println("Unknown command: " + args[0]);
                printUsage(err);
                yield 1;
            }
        };
    }

    private static int handleInspect(String[] args, PrintStream out, PrintStream err) {
        if (args.length < 2) {
            err.println("Usage: java Main inspect <file.kv>");
            return 1;
        }
        try {
            Map<String, String> data = loadKvFile(Path.of(args[1]));
            MerkleTree tree = MerkleTree.fromMap(data);
            out.println("Root Hash : " + tree.rootHashHex());
            out.println("Entry Count: " + tree.size());
            out.print(tree.renderAsciiTree());
            return 0;
        } catch (IOException | IllegalArgumentException e) {
            err.println("Error: " + e.getMessage());
            return 1;
        }
    }

    private static int handleDiff(String[] args, PrintStream out, PrintStream err) {
        if (args.length < 3) {
            err.println("Usage: java Main diff <left.kv> <right.kv>");
            return 1;
        }
        try {
            MerkleTree left = MerkleTree.fromMap(loadKvFile(Path.of(args[1])));
            MerkleTree right = MerkleTree.fromMap(loadKvFile(Path.of(args[2])));
            MerkleTree.DiffReport report = left.diff(right);
            printDiffReport(report, out);
            return 0;
        } catch (IOException | IllegalArgumentException e) {
            err.println("Error: " + e.getMessage());
            return 1;
        }
    }

    private static int handleProve(String[] args, PrintStream out, PrintStream err) {
        if (args.length < 3) {
            err.println("Usage: java Main prove <file.kv> <key>");
            return 1;
        }
        try {
            MerkleTree tree = MerkleTree.fromMap(loadKvFile(Path.of(args[1])));
            String key = args[2];
            Optional<MerkleTree.InclusionProof> maybeProof = tree.generateProof(key);
            if (maybeProof.isEmpty()) {
                err.println("Key not found in dataset: " + key);
                return 1;
            }
            MerkleTree.InclusionProof proof = maybeProof.get();
            out.println("Key       : " + proof.key());
            out.println("Value     : " + proof.value());
            out.println("Root Hash : " + proof.rootHashHex());
            out.println("Steps     : " + formatSteps(proof.steps()));
            out.println("Verified  : " + MerkleTree.verifyProof(proof));
            return 0;
        } catch (IOException | IllegalArgumentException e) {
            err.println("Error: " + e.getMessage());
            return 1;
        }
    }

    private static int handleVerify(String[] args, PrintStream out, PrintStream err) {
        if (args.length < 5) {
            err.println("Usage: java Main verify <rootHex> <key> <value> <stepsSpec|empty>");
            return 1;
        }
        try {
            String rootHex = args[1];
            String key = args[2];
            String value = args[3];
            List<MerkleTree.ProofStep> steps = parseSteps(args[4]);
            MerkleTree.InclusionProof proof =
                    new MerkleTree.InclusionProof(key, value, rootHex, steps);
            boolean valid = MerkleTree.verifyProof(proof);
            out.println("Proof Valid: " + valid);
            return valid ? 0 : 2;
        } catch (IllegalArgumentException e) {
            err.println("Invalid proof format: " + e.getMessage());
            return 1;
        }
    }

    private static void runDemo(PrintStream out) {
        out.println("=== Merkle Tree Sync & Audit Proof Demo ===");
        out.println();

        Map<String, String> small = new LinkedHashMap<>();
        small.put("svc.auth.timeout_ms", "1500");
        small.put("svc.billing.currency", "USD");
        small.put("svc.cache.ttl_sec", "300");
        small.put("svc.db.pool_max", "32");
        small.put("svc.edge.tls_mode", "strict");
        small.put("svc.queue.prefetch", "64");
        MerkleTree smallTree = MerkleTree.fromMap(small);
        out.println("1) ASCII Merkle Tree Snapshot (6 config keys):");
        out.print(smallTree.renderAsciiTree());
        out.println();

        Map<String, String> replicaA = new LinkedHashMap<>();
        Map<String, String> replicaB = new LinkedHashMap<>();
        for (int i = 0; i < 64; i++) {
            String k = String.format("shard:%03d:config", i);
            String v = "v1-hash-" + (i * 31 + 7);
            replicaA.put(k, v);
            replicaB.put(k, v);
        }
        // Introduce 3 realistic replica drift events:
        replicaB.put("shard:019:config", "v2-hotfix-991"); // MODIFIED
        replicaB.remove("shard:042:config");               // REMOVED
        replicaB.put("shard:064:config", "v1-new-shard");  // ADDED

        MerkleTree treeA = MerkleTree.fromMap(replicaA);
        MerkleTree treeB = MerkleTree.fromMap(replicaB);
        MerkleTree.DiffReport report = treeA.diff(treeB);

        out.println("2) Anti-Entropy Replica Diff (64-key cluster, 3 drifted keys):");
        printDiffReport(report, out);
        out.println();

        String targetKey = "shard:019:config";
        MerkleTree.InclusionProof validProof = treeB.generateProof(targetKey).orElseThrow();
        MerkleTree.InclusionProof tamperedProof =
                new MerkleTree.InclusionProof(
                        validProof.key(),
                        "tampered-value",
                        validProof.rootHashHex(),
                        validProof.steps());

        out.println("3) Compact Inclusion Proof Verification:");
        out.println("   Key             : " + validProof.key());
        out.println("   Value           : " + validProof.value());
        out.println("   Proof Depth     : " + validProof.steps().size() + " sibling hashes");
        out.println("   Authentic Check : " + MerkleTree.verifyProof(validProof));
        out.println("   Tampered Check  : " + MerkleTree.verifyProof(tamperedProof));
    }

    private static void printDiffReport(MerkleTree.DiffReport report, PrintStream out) {
        out.println("Left Root        : " + report.leftRoot());
        out.println("Right Root       : " + report.rightRoot());
        out.println("Entries (L / R)  : " + report.leftCount() + " / " + report.rightCount());
        out.println("Hash Comparisons : " + report.hashComparisons()
                + String.format(" (%.1f%% fewer than full scan)", report.comparisonSavingsPercent()));
        out.println("Subtrees Skipped : " + report.subtreesSkipped());
        out.println("Delta Count      : " + report.entries().size());
        for (MerkleTree.DiffEntry entry : report.entries()) {
            switch (entry.type()) {
                case ADDED -> out.println("  [+] ADDED    " + entry.key() + " = " + entry.rightValue());
                case REMOVED -> out.println("  [-] REMOVED  " + entry.key() + " (was " + entry.leftValue() + ")");
                case MODIFIED -> out.println(
                        "  [~] MODIFIED " + entry.key() + ": " + entry.leftValue() + " -> " + entry.rightValue());
            }
        }
    }

    public static Map<String, String> loadKvFile(Path path) throws IOException {
        List<String> lines = Files.readAllLines(path, StandardCharsets.UTF_8);
        Map<String, String> map = new LinkedHashMap<>();
        int lineNum = 0;
        for (String raw : lines) {
            lineNum++;
            String line = raw.trim();
            if (line.isEmpty() || line.startsWith("#")) {
                continue;
            }
            int eq = line.indexOf('=');
            if (eq <= 0) {
                throw new IllegalArgumentException(
                        "Malformed key=value line " + lineNum + " in " + path + ": " + raw);
            }
            String key = line.substring(0, eq).trim();
            String value = line.substring(eq + 1).trim();
            map.put(key, value);
        }
        return map;
    }

    public static String formatSteps(List<MerkleTree.ProofStep> steps) {
        if (steps.isEmpty()) {
            return "empty";
        }
        List<String> parts = new ArrayList<>(steps.size());
        for (MerkleTree.ProofStep step : steps) {
            String side = step.siblingSide() == MerkleTree.Side.LEFT ? "L" : "R";
            parts.add(step.splitBit() + ":" + side + ":" + step.siblingHashHex());
        }
        return String.join(",", parts);
    }

    public static List<MerkleTree.ProofStep> parseSteps(String spec) {
        if (spec == null || spec.isBlank() || "empty".equalsIgnoreCase(spec.trim())) {
            return List.of();
        }
        String[] tokens = spec.split(",");
        List<MerkleTree.ProofStep> steps = new ArrayList<>(tokens.length);
        for (String token : tokens) {
            String[] parts = token.trim().split(":");
            if (parts.length != 3) {
                throw new IllegalArgumentException("Expected bit:L|R:hex, got: " + token);
            }
            int bit = Integer.parseInt(parts[0]);
            MerkleTree.Side side = switch (parts[1].toUpperCase()) {
                case "L" -> MerkleTree.Side.LEFT;
                case "R" -> MerkleTree.Side.RIGHT;
                default -> throw new IllegalArgumentException("Side must be L or R, got: " + parts[1]);
            };
            steps.add(new MerkleTree.ProofStep(bit, side, parts[2]));
        }
        return steps;
    }

    private static void printUsage(PrintStream out) {
        out.println("Merkle Tree Sync & Proof CLI (Java 21)");
        out.println("Usage:");
        out.println("  java Main                                   Run interactive simulation demo");
        out.println("  java Main inspect <file.kv>                 Print root hash and ASCII Merkle tree");
        out.println("  java Main diff <left.kv> <right.kv>         Run top-down anti-entropy diff");
        out.println("  java Main prove <file.kv> <key>             Generate & verify an inclusion proof");
        out.println("  java Main verify <root> <key> <val> <steps> Verify an inclusion proof");
    }
}
