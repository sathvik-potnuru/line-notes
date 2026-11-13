/**
 * Status-bar item showing how much of the current file has been read.
 * Clicking it jumps to the read marker.
 */
import * as vscode from 'vscode';
import { readPercent } from '../core/progress';
import { AnnotationService } from './annotationService';
import { readSettings, totalLines } from './util';

export class ReadStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private visible = false;

  constructor(private readonly service: AnnotationService) {
    this.item = vscode.window.createStatusBarItem('lineNotes.readProgress', vscode.StatusBarAlignment.Right, 110);
    this.item.name = 'Line Notes: Reading Progress';
    this.item.command = 'lineNotes.goToReadMarker';
    this.disposables.push(
      this.item,
      service.onDidChange(() => this.update()),
      vscode.window.onDidChangeActiveTextEditor(() => this.update()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('lineNotes')) {
          this.update();
        }
      }),
    );
    this.update();
  }

  /** Text currently shown, or undefined when the item is hidden (used by tests). */
  get text(): string | undefined {
    return this.visible ? this.item.text : undefined;
  }

  update(): void {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !this.service.isSupported(editor.document) || !readSettings().statusBar) {
      this.visible = false;
      this.item.hide();
      return;
    }
    const read = this.service.get(editor.document.uri)?.notes.read;
    const total = totalLines(editor.document);
    const percent = readPercent(read?.line, total);
    this.item.text = `$(book) ${percent}%`;
    this.item.tooltip = read
      ? `Line Notes: read up to line ${Math.min(read.line, Math.max(1, total))} of ${total} (${percent}%). Click to jump to your place.`
      : 'Line Notes: no read marker in this file yet. Use "Mark Read Up To Here" (Ctrl+Alt+R) to remember how far you got.';
    this.visible = true;
    this.item.show();
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
