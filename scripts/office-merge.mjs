// Dry-run-first merge planner/executor for two campus office databases.
//
//   node scripts/office-merge.mjs --source <src.sqlite3> --target <dst.sqlite3> \
//     --mapping <mapping.json>
//
// Dry-run is the default and never writes. Production writes require --apply
// together with --backup <new-file.sqlite3>. New Worker Tokens are only
// generated during apply and written to --tokens-out (0600), never stdout.
//
//   node scripts/office-merge.mjs --source ... --target ... --emit-template mapping.json
import { applyMerge, dryRunMerge, emitMappingTemplate } from '../src/office-merge.js';

function parseArgs(argv) {
  const options = { apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') options.source = argv[++i];
    else if (arg === '--target') options.target = argv[++i];
    else if (arg === '--mapping') options.mapping = argv[++i];
    else if (arg === '--backup') options.backup = argv[++i];
    else if (arg === '--tokens-out') options.tokensOut = argv[++i];
    else if (arg === '--emit-template') options.emitTemplate = argv[++i];
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function usage() {
  return [
    'Usage: node scripts/office-merge.mjs --source <source.sqlite3> --target <target.sqlite3> [options]',
    '  --mapping <file>          explicit mapping JSON (required for dry-run/apply)',
    '  --emit-template <file>    write a mapping template and exit (read-only)',
    '  --apply                   apply the merge (default: dry-run, no writes)',
    '  --backup <file>           required with --apply; must not exist yet',
    '  --tokens-out <file>       required with --apply when new members need tokens; 0600 JSON, never printed',
  ].join('\n');
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(JSON.stringify({ error: error.message }));
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    console.log(usage());
    return;
  }
  if (!options.source || !options.target) {
    console.error(JSON.stringify({ error: '--source and --target are required' }));
    process.exitCode = 1;
    return;
  }
  try {
    let result;
    if (options.emitTemplate) {
      result = emitMappingTemplate({
        sourcePath: options.source,
        targetPath: options.target,
        outputPath: options.emitTemplate,
      });
    } else if (options.apply) {
      if (!options.backup) throw new Error('--apply requires --backup <file>');
      if (!options.mapping) throw new Error('--apply requires --mapping <file>');
      result = applyMerge({
        sourcePath: options.source,
        targetPath: options.target,
        mapping: options.mapping,
        backupPath: options.backup,
        tokensOutPath: options.tokensOut,
      });
    } else {
      if (!options.mapping) throw new Error('dry-run requires --mapping <file>; use --emit-template first');
      result = dryRunMerge({
        sourcePath: options.source,
        targetPath: options.target,
        mapping: options.mapping,
      });
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ error: String(error?.message || error) }));
    process.exitCode = 1;
  }
}

main();
