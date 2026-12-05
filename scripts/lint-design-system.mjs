import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const shared = 'packages/design-system/src/';
const files = execFileSync('git', [
  'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'projects', shared,
], { cwd: root, encoding: 'utf8' }).split('\0');

function report(file, line, message) {
  console.error(`${file}:${line} ${message}`);
  process.exitCode = 1;
}

for (const file of new Set(files)) {
  if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
  const filename = resolve(root, file);
  if (!existsSync(filename)) continue;

  const isShared = file.startsWith(shared);
  const source = ts.createSourceFile(file, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest);
  const flag = (node, message) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    report(file, line + 1, message);
  };

  function visit(node) {
    let moduleName;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      moduleName = node.moduleSpecifier;
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      moduleName = node.moduleReference.expression;
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      moduleName = node.arguments[0];
    }

    if (!isShared && moduleName && ts.isStringLiteralLike(moduleName) && /^@ui-sdk\/react(?:\/|$)/.test(moduleName.text)) {
      flag(moduleName, 'Import UI SDK controls through @jasonkeung/design-system.');
    }

    if (ts.isJsxAttribute(node) && ['asChild', 'nativeButton'].includes(node.name.getText(source))) {
      flag(node, 'Compose UI SDK controls with the render prop.');
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(source).split('.').at(-1);
      if (name === 'TooltipProvider' || name === 'DirectionProvider') {
        flag(node.tagName, 'Remove the provider wrapper. UI SDK resolves tooltips and direction without it.');
      }
    }

    if (isShared && ts.isStringLiteralLike(node) && /(?:^|[:\s])!?transition-all!?(?=\s|$)/.test(node.text)) {
      flag(node, 'Name the properties being transitioned and honor reduced motion.');
    }

    ts.forEachChild(node, visit);
  }

  visit(source);
}

for (const file of ['projects/site/web/src/index.css', 'projects/personal-agent/web/index.css']) {
  const firstLine = readFileSync(resolve(root, file), 'utf8').split(/\r?\n/, 1)[0];
  if (firstLine !== '@layer ui-sdk;') report(file, 1, 'Keep @layer ui-sdk; above the Tailwind imports.');
}

if (!process.exitCode) console.log('Design-system lint passed.');
