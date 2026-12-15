/**
 * LightNVR Web Interface Stream Delete Modal Component
 * Preact component for the stream delete modal
 */

import { useState } from "preact/hooks";
import { useI18n } from "../../../i18n.js";
import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  IconButton,
  Spinner,
} from "../../ui/index.js";

/**
 * StreamDeleteModal component
 * @param {Object} props Component props
 * @param {string} props.streamId ID of the stream to delete
 * @param {string} props.streamName Name of the stream to display
 * @param {Function} props.onClose Function to call when the modal is closed
 * @param {Function} props.onDisable Function to call when the disable button is clicked
 * @param {Function} props.onDelete Function to call when the delete button is clicked
 * @param {boolean} props.isDeleting Whether a delete operation is in progress
 * @param {boolean} props.isDisabling Whether a disable operation is in progress
 * @returns {JSX.Element} StreamDeleteModal component
 */
export function StreamDeleteModal({
  streamId,
  streamName,
  onClose,
  onDisable,
  onDelete,
  isDeleting = false,
  isDisabling = false,
}) {
  const { t } = useI18n();
  const [isConfirmDelete, setIsConfirmDelete] = useState(false);
  const isLoading = isDeleting || isDisabling;
  const displayStreamName = streamName || streamId;

  const disableEffects = [
    t("streams.disableStreamBulletStopProcessing"),
    t("streams.disableStreamBulletLiveDisabled"),
    t("streams.disableStreamBulletRecordingDisabled"),
    t("streams.disableStreamBulletAudioDisabled"),
    t("streams.disableStreamBulletDetectionDisabled"),
    t("streams.disableStreamBulletConfigurationPreserved"),
    t("streams.disableStreamBulletRecordingsKept"),
    t("streams.disableStreamBulletCanReenable"),
  ];

  const deleteEffects = [
    t("streams.deleteStreamBulletRemoved"),
    t("streams.deleteStreamBulletConfigurationDeleted"),
    t("streams.deleteStreamBulletRecordingsAccessible"),
    t("streams.deleteStreamBulletCannotRecover"),
  ];

  // Show delete confirmation step
  const showDeleteConfirmation = () => {
    setIsConfirmDelete(true);
  };

  // Handle disable stream - don't close modal, let parent handle it via onSuccess/onError
  const handleDisable = () => {
    onDisable(streamId);
  };

  // Handle delete stream - don't close modal, let parent handle it via onSuccess/onError
  const handleDelete = () => {
    onDelete(streamId);
  };

  const renderEffectList = (items, tone) => (
    <ul class="grid gap-2 sm:grid-cols-2">
      {items.map((item) => (
        <li
          key={item}
          class="flex items-start gap-2 text-sm text-muted-foreground leading-5"
        >
          <span
            class={`mt-1.5 h-1.5 w-1.5 rounded-full flex-shrink-0 ${tone === "danger" ? "bg-danger" : "bg-warning"}`}
            aria-hidden="true"
          ></span>
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );

  const renderActionSection = ({
    action,
    title,
    description,
    details,
    buttonLabel,
    buttonVariant,
    icon,
    tone,
    onAction,
  }) => (
    <section class="py-5">
      <div class="flex items-start gap-4">
        <div
          class={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg ${
            tone === "danger"
              ? "bg-danger/10 text-danger"
              : "bg-warning/10 text-warning"
          }`}
          aria-hidden="true"
        >
          {icon}
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <h4 class="text-base font-semibold leading-6">{title}</h4>
                <Badge tone={tone}>{action}</Badge>
              </div>
              <p class="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                {description}
              </p>
            </div>

            <Button
              variant={buttonVariant}
              class="flex-shrink-0"
              onClick={onAction}
              disabled={isLoading}
            >
              {buttonLabel}
            </Button>
          </div>

          <div class="mt-4">{renderEffectList(details, tone)}</div>
        </div>
      </div>
    </section>
  );

  return (
    <Dialog
      size="lg"
      header={false}
      aria-labelledby="stream-delete-modal-title"
      onClose={isLoading ? undefined : onClose}
      dismissOnBackdrop
    >
      <div class="flex items-start justify-between gap-4 border-b border-border px-6 py-5">
        <div class="flex min-w-0 items-start gap-3">
          <div
            class={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg ${
              isConfirmDelete
                ? "bg-danger/10 text-danger"
                : "bg-warning/10 text-warning"
            }`}
            aria-hidden="true"
          >
            <Icon name={isConfirmDelete ? "alert" : "trash"} size={20} />
          </div>

          <div class="min-w-0">
            <h3
              id="stream-delete-modal-title"
              class="text-lg font-semibold leading-6"
            >
              {isLoading
                ? isDeleting
                  ? t("streams.deletingStream")
                  : t("streams.disablingStream")
                : isConfirmDelete
                  ? t("streams.confirmPermanentDeletion")
                  : t("streams.streamActions")}
            </h3>
            {!isLoading && (
              <p class="mt-1 text-sm text-muted-foreground">
                {isConfirmDelete
                  ? t("streams.streamDeleteCannotBeUndone")
                  : t("streams.chooseFollowingOptions")}
              </p>
            )}
          </div>
        </div>

        {!isLoading && (
          <IconButton
            label={t("common.close")}
            size="sm"
            data-dialog-close
            onClick={onClose}
          >
            <Icon name="x" size={20} />
          </IconButton>
        )}
      </div>

      <DialogBody>
        {isLoading ? (
          <div class="flex flex-col items-center justify-center py-12 text-center">
            <Spinner
              size="lg"
              label={
                isDeleting
                  ? t("streams.permanentlyDeletingStream")
                  : t("streams.disablingStreamProgress")
              }
            />
            <p class="mt-5 text-sm font-medium text-foreground">
              {isDeleting
                ? t("streams.permanentlyDeletingStream")
                : t("streams.disablingStreamProgress")}
            </p>
            <p class="mt-2 text-sm text-muted-foreground">
              {t("streams.thisMayTakeAFewSeconds")}
            </p>
          </div>
        ) : !isConfirmDelete ? (
          <div>
            <div class="mb-6">
              <p class="text-sm font-medium text-foreground">
                {t("streams.whatWouldYouLikeToDoWith", {
                  streamName: displayStreamName,
                })}
              </p>
              <Badge tone="muted" class="mt-3">
                {displayStreamName}
              </Badge>
            </div>

            <div class="divide-y divide-border border-y border-border">
              {renderActionSection({
                action: t("common.disable"),
                title: t("streams.disableStreamSoftDelete"),
                description: t("streams.disableStreamExplanation"),
                details: disableEffects,
                buttonLabel: t("common.disable"),
                buttonVariant: "warning",
                tone: "warning",
                onAction: handleDisable,
                icon: <Icon name="stop" size={20} />,
              })}

              {renderActionSection({
                action: t("common.delete"),
                title: t("streams.deleteStreamPermanent"),
                description: t("streams.deleteStreamExplanation"),
                details: deleteEffects,
                buttonLabel: t("common.delete"),
                buttonVariant: "danger",
                tone: "danger",
                onAction: showDeleteConfirmation,
                icon: <Icon name="trash" size={20} />,
              })}
            </div>
          </div>
        ) : (
          <div>
            <div class="rounded-lg border border-danger/20 bg-danger/5 px-5 py-4">
              <div class="flex items-start gap-4">
                <div class="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-danger/10 text-danger">
                  <Icon name="alert" size={20} />
                </div>
                <div class="min-w-0 flex-1">
                  <h4 class="text-lg font-semibold leading-6">
                    {t("streams.areYouSureDeletePermanent", {
                      streamName: displayStreamName,
                    })}
                  </h4>
                  <p class="mt-2 text-sm leading-6 text-muted-foreground">
                    {t("streams.streamDeleteCannotBeUndone")}
                  </p>
                </div>
              </div>
            </div>
            <div class="mt-5">{renderEffectList(deleteEffects, "danger")}</div>
          </div>
        )}
      </DialogBody>

      {isConfirmDelete && !isLoading && (
        <DialogFooter>
          <Button onClick={() => setIsConfirmDelete(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" onClick={handleDelete}>
            {t("streams.yesDeletePermanently")}
          </Button>
        </DialogFooter>
      )}
    </Dialog>
  );
}
