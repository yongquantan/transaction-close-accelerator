import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface DiscardedResultFinding {
  file: string;
  line: number;
  character: number;
  text: string;
}

export function findDiscardedStageResults(targets: string[], ignores: string[] = []): DiscardedResultFinding[] {
  const files = targets.flatMap((target) => collectFiles(path.resolve(target), ignores));
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    skipLibCheck: true,
    allowSyntheticDefaultImports: true,
    esModuleInterop: true
  });
  const checker = program.getTypeChecker();
  const findings: DiscardedResultFinding[] = [];

  for (const sourceFile of program.getSourceFiles()) {
    if (sourceFile.isDeclarationFile || !files.includes(sourceFile.fileName)) continue;
    const visit = (node: ts.Node) => {
      if (ts.isExpressionStatement(node)) {
        const type = checker.getTypeAtLocation(node.expression);
        if (isResultLike(type)) {
          const position = sourceFile.getLineAndCharacterOfPosition(node.getStart());
          findings.push({
            file: sourceFile.fileName,
            line: position.line + 1,
            character: position.character + 1,
            text: node.getText(sourceFile)
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  return findings;
}

function isResultLike(type: ts.Type): boolean {
  if (type.getProperty("ok") && (type.getProperty("value") || type.getProperty("error"))) {
    return true;
  }
  if (type.isUnion()) return type.types.some(isResultLike);
  return false;
}

function collectFiles(target: string, ignores: string[]): string[] {
  if (ignores.some((ignore) => target.includes(path.resolve(ignore)))) return [];
  if (!fs.existsSync(target)) return [];
  const stat = fs.statSync(target);
  if (stat.isFile()) return target.endsWith(".ts") || target.endsWith(".tsx") ? [target] : [];
  return fs
    .readdirSync(target)
    .flatMap((entry) => collectFiles(path.join(target, entry), ignores))
    .filter((file) => !file.includes("node_modules"));
}

function parseArgs(argv: string[]) {
  const targets: string[] = [];
  const ignores: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--ignore") {
      ignores.push(argv[index + 1]);
      index += 1;
    } else {
      targets.push(argv[index]);
    }
  }
  return { targets: targets.length ? targets : ["src"], ignores };
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] === thisFile) {
  const { targets, ignores } = parseArgs(process.argv.slice(2));
  const findings = findDiscardedStageResults(targets, ignores);
  if (findings.length > 0) {
    for (const finding of findings) {
      console.error(
        `${path.relative(process.cwd(), finding.file)}:${finding.line}:${finding.character} discarded Result expression: ${finding.text}`
      );
    }
    process.exit(1);
  }
}
