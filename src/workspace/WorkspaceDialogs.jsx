import { lazy, Suspense, useEffect, useState } from 'react';
import { plugins, pluginAvailable } from '../plugins';
import AddAlignmentTextDialog from '../plugins/builtin/alignment/AddAlignmentTextDialog';
import SequenceEditDialog from '../dialogs/SequenceEditDialog';
import PrimerOverviewDialog from '../dialogs/PrimerOverviewDialog';
import DetectFeaturesDialog from '../dialogs/DetectFeaturesDialog';
import MyPrimersDialog from '../dialogs/MyPrimersDialog';
import MyEnzymesDialog from '../dialogs/MyEnzymesDialog';
import EnzymeDatabaseDialog from '../dialogs/EnzymeDatabaseDialog';
import DigestionOverviewDialog from '../dialogs/DigestionOverviewDialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import { Button } from '../components/ui/button';
import { isTauri } from '../tauriApi';
import { T, useTranslation } from '@/i18n';

const lazyDialogs = new Map();

function PluginDialog({ plugin, open, ...props }) {
  const [hasOpened, setHasOpened] = useState(open);
  useEffect(() => {
    if (open) setHasOpened(true);
  }, [open]);
  if (!hasOpened || (!plugin.dialog && !plugin.dialogLoader)) return null;
  if (plugin.dialogLoader && !lazyDialogs.has(plugin.id)) {
    lazyDialogs.set(plugin.id, lazy(plugin.dialogLoader));
  }
  const DialogComp = plugin.dialog || lazyDialogs.get(plugin.id);
  return (
    <Suspense fallback={null}>
      <DialogComp open={open} {...props} />
    </Suspense>
  );
}

export default function WorkspaceDialogs({
  agentLocked = false,
  projectId,
  moleculeType,
  isDna,
  sequence,
  features,
  enzymes,
  topology,
  alignments,
  hiddenAlignIds,
  onToggleAlignmentVisible,
  primers,
  tmParams,
  myPrimers,
  myEnzymes,
  enzymeFilter,
  enzymeLabelLigatures = false,
  onEnzymeFilterChange,
  enzymeProvider,
  onEnzymeProviderChange,
  providerIndex,
  disabledPlugins,
  onOpenSnapshot,
  mapName,
  background,
  setEditorBackground,
  alignmentCacheRef,
  openPrimerEditorRef,
  primerOverviewOpen,
  setPrimerOverviewOpen,
  detectFeaturesOpen,
  setDetectFeaturesOpen,
  myPrimersOpen,
  setMyPrimersOpen,
  myEnzymesOpen,
  setMyEnzymesOpen,
  enzymeDbOpen,
  setEnzymeDbOpen,
  digestionOverviewOpen,
  setDigestionOverviewOpen,
  onDigestionCutSelect,
  myPrimerBinding,
  pluginDialogs,
  setPluginDialogs,
  alignTextOpen,
  setAlignTextOpen,
  editDialog,
  handleEditConfirm,
  handleEditCancel,
  primerDeleteConfirm,
  setPrimerDeleteConfirm,
  handleDeletePrimer,
  handlePrimerChange,
  handleFeatureAdd,
  handleAddMyPrimerToFile,
  handleAddAllBindingPrimers,
  handleDeleteMyPrimer,
  handleMyEnzymesChange,
  handleAddAlignment,
  handleAddAlignmentText,
  handleRemoveAlignment,
  refreshProject,
}) {
  const { t } = useTranslation();
  return (
    <>
      {isDna && (
        <PrimerOverviewDialog
          open={!agentLocked && primerOverviewOpen}
          onOpenChange={setPrimerOverviewOpen}
          primers={primers}
          tmParams={tmParams}
          alignmentCacheRef={alignmentCacheRef}
          onPrimerChange={handlePrimerChange}
          onEditPrimer={(p) => {
            openPrimerEditorRef.current?.(p);
          }}
        />
      )}

      <DetectFeaturesDialog
        open={!agentLocked && detectFeaturesOpen}
        onOpenChange={setDetectFeaturesOpen}
        projectId={projectId}
        features={features}
        onAddFeature={handleFeatureAdd}
      />

      {isDna && (
        <MyPrimersDialog
          open={!agentLocked && myPrimersOpen}
          onOpenChange={setMyPrimersOpen}
          myPrimers={myPrimers}
          currentPrimers={primers}
          binding={myPrimerBinding}
          onAddPrimer={handleAddMyPrimerToFile}
          onAddAllBinding={handleAddAllBindingPrimers}
          onDelete={handleDeleteMyPrimer}
        />
      )}

      {isDna && (
        <DigestionOverviewDialog
          open={digestionOverviewOpen}
          onOpenChange={setDigestionOverviewOpen}
          enzymes={enzymes}
          sequenceLength={sequence?.length ?? 0}
          enzymeFilter={enzymeFilter}
          enzymeLabelLigatures={enzymeLabelLigatures}
          onEnzymeFilterChange={onEnzymeFilterChange}
          myEnzymes={myEnzymes}
          enzymeProvider={enzymeProvider}
          providerIndex={providerIndex}
          onCutSelect={onDigestionCutSelect}
        />
      )}

      {isDna && (
        <MyEnzymesDialog
          open={myEnzymesOpen}
          onOpenChange={setMyEnzymesOpen}
          enzymes={myEnzymes}
          onChange={handleMyEnzymesChange}
        />
      )}

      {isDna && (
        <EnzymeDatabaseDialog
          open={enzymeDbOpen}
          onOpenChange={setEnzymeDbOpen}
          enzymeProvider={enzymeProvider}
          onEnzymeProviderChange={onEnzymeProviderChange}
          projectEnzymes={enzymes}
          plasmidLength={sequence?.length ?? 0}
          enzymeLabelLigatures={enzymeLabelLigatures}
        />
      )}

      {plugins
        .filter((plugin) =>
          pluginAvailable(plugin, { moleculeType, disabledPlugins, projectId, isTauri }),
        )
        .map((plugin) => {
          if (!plugin.dialog && !plugin.dialogLoader) return null;
          const editsProject = plugin.id === 'alignment' || plugin.id === 'codonOptimization';
          return (
            <PluginDialog
              key={plugin.id}
              plugin={plugin}
              open={!agentLocked || !editsProject ? !!pluginDialogs[plugin.dialogKey] : false}
              onOpenChange={(open) =>
                setPluginDialogs((prev) => ({
                  ...prev,
                  [plugin.dialogKey]: open,
                }))
              }
              projectId={projectId}
              topology={topology}
              enzymes={enzymes}
              myEnzymes={myEnzymes}
              enzymeFilter={enzymeFilter}
              enzymeLabelLigatures={enzymeLabelLigatures}
              dialogState={pluginDialogs[plugin.dialogKey]}
              onOpenSnapshot={onOpenSnapshot}
              sequence={sequence}
              fileName={mapName}
              alignments={alignments}
              hiddenAlignIds={hiddenAlignIds}
              onToggleAlignmentVisible={onToggleAlignmentVisible}
              onAddAlignment={handleAddAlignment}
              onRemoveAlignment={handleRemoveAlignment}
              features={features}
              onProjectChanged={refreshProject}
              watermark={background === 'folding'}
              onToggleWatermark={() =>
                setEditorBackground(moleculeType, background === 'folding' ? 'none' : 'folding')
              }
            />
          );
        })}

      {isDna && (
        <AddAlignmentTextDialog
          open={!agentLocked && alignTextOpen}
          onOpenChange={setAlignTextOpen}
          onSubmit={handleAddAlignmentText}
        />
      )}

      {/* --- Sequence Edit Dialog --- */}
      <SequenceEditDialog
        open={!agentLocked && editDialog.open}
        mode={editDialog.mode}
        cursorIndex={editDialog.cursorIndex}
        selStart={editDialog.selStart}
        selEnd={editDialog.selEnd}
        selectedText={editDialog.selectedText}
        initialText={editDialog.initialText}
        onConfirm={handleEditConfirm}
        onCancel={handleEditCancel}
        moleculeType={moleculeType}
        clipboardMeta={editDialog.clipboardMeta}
      />

      {/* --- Primer delete confirmation --- */}
      <Dialog
        open={!agentLocked && !!primerDeleteConfirm}
        onOpenChange={(open) => {
          if (!open) setPrimerDeleteConfirm(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>{'Delete Primer?'}</T>
            </DialogTitle>
            <DialogDescription>
              {t('Delete primer "{name}"? You can undo this with Ctrl+Z.', {
                name: primers.find((p) => p.id === primerDeleteConfirm)?.name,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setPrimerDeleteConfirm(null)}>
              <T>{'Cancel'}</T>
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                const id = primerDeleteConfirm;
                setPrimerDeleteConfirm(null);
                await handleDeletePrimer(id);
              }}
            >
              <T>{'Delete'}</T>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
