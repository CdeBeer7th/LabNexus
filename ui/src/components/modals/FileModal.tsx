// src/components/modals/FileModal.tsx

import { memo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface FileModalProps {
  modalid: string;
  isOpen: boolean;
  closeModal: () => void;
  currentWorkingFile: string;
  onSaveFileModalData: () => void;
}

const FileModal = memo(({
  isOpen,
  closeModal,
  currentWorkingFile,
  onSaveFileModalData,
}: FileModalProps) => {
  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeModal(); }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Save File Data</DialogTitle>
          <DialogDescription>
            Save data for the current working file to persist your changes.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => { e.preventDefault(); onSaveFileModalData(); }}
          className="flex flex-col gap-4"
          id="fileModalForm"
        >
          <p className="text-foreground">
            Save data for the current working file: <strong>{currentWorkingFile}</strong>
          </p>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal}>
              Cancel
            </Button>
            <Button type="submit">
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
});

export default FileModal;
