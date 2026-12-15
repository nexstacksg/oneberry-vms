/**
 * Streams Page Object Model
 */

import { Locator } from '@playwright/test';
import { BasePage } from './BasePage';
import { sleep } from '../fixtures/test-fixtures';

export class StreamsPage extends BasePage {
  protected path = '/streams.html';

  // Locators
  get pageTitle(): Locator {
    return this.page.locator('h1, .page-title').first();
  }

  get addStreamButton(): Locator {
    // The one "Add Camera" button in StreamsView.jsx
    return this.page.locator('#add-stream-btn, button:has-text("Add Camera")').first();
  }

  // Add Camera dialog (AddCameraDialog.jsx): discovery first, manual entry behind a link
  get addCameraDialog(): Locator {
    return this.page.locator('#add-camera-dialog');
  }

  get addCameraCloseButton(): Locator {
    return this.addCameraDialog.locator('button[aria-label="Close"]').first();
  }

  get streamsList(): Locator {
    // T5 (#399) replaced the streams table with a responsive card grid.
    return this.page.locator('#streams-grid').first();
  }

  get streamCards(): Locator {
    // Each <StreamCard> is wrapped in a [role="listitem"] within #streams-grid.
    return this.page.locator('#streams-grid [role="listitem"]');
  }

  get refreshButton(): Locator {
    return this.page.locator('button').filter({ hasText: /refresh/i }).first();
  }

  // Modal locators - StreamConfigModal is a fixed overlay with unique ID
  get addStreamModal(): Locator {
    // Support both the legacy and current modal IDs.
    return this.page.locator('#stream-modal, #stream-config-modal').first();
  }

  get streamNameInput(): Locator {
    // Scope to the stream config modal to avoid conflicts with other modals
    return this.addStreamModal.locator('#stream-name');
  }

  get streamUrlInput(): Locator {
    // Scope to the stream config modal to avoid conflicts with other modals
    return this.addStreamModal.locator('#stream-url');
  }

  get streamResolutionSelect(): Locator {
    return this.addStreamModal.locator('#stream-resolution');
  }

  get streamFpsSelect(): Locator {
    return this.addStreamModal.locator('#stream-fps');
  }

  get saveButton(): Locator {
    // The save button has btn-primary class and text "Add Stream" or "Update Stream"
    // It's in the modal footer alongside the Cancel button
    // Use the modal locator to ensure we're finding the right button (not the zone config button)
    return this.addStreamModal.locator('button.btn-primary').filter({ hasText: /add stream|update stream/i }).first();
  }

  get streamModalTitle(): Locator {
    return this.addStreamModal.locator('h3').first();
  }

  /**
   * Get the Clone button for a specific stream row by stream name
   */
  cloneButtonForStream(streamName: string): Locator {
    return this.getStreamByName(streamName).locator('button[title="Clone Stream"]');
  }

  /**
   * Click the clone button on a named stream and wait for the modal to open
   */
  async clickCloneStream(streamName: string): Promise<void> {
    await this.cloneButtonForStream(streamName).click();
    await this.addStreamModal.waitFor({ state: 'visible', timeout: 5000 });
    await this.streamNameInput.waitFor({ state: 'visible', timeout: 5000 });
    await sleep(300);
  }

  get cancelButton(): Locator {
    // The cancel button is in the modal with text "Cancel" - scope to the modal
    return this.addStreamModal.locator('button').filter({ hasText: /^cancel$/i }).first();
  }

  /**
   * Get count of streams displayed
   */
  async getStreamCount(): Promise<number> {
    await sleep(1000); // Wait for data to load
    // Wait for the streams grid to be visible first
    try {
      await this.streamsList.waitFor({ state: 'visible', timeout: 5000 });
    } catch (e) {
      // Grid might not render if no streams
      return 0;
    }
    await sleep(500); // Wait for list to render
    return await this.streamCards.count();
  }

  /**
   * Get a stream card by name. Cards expose `data-stream="<name>"` on the
   * inner .stream-card so we can match precisely rather than relying on
   * text substring matching (which would collide for names that share a
   * prefix).
   */
  getStreamByName(name: string): Locator {
    return this.page.locator(`#streams-grid [role="listitem"]:has(.stream-card[data-stream="${name}"])`).first();
  }

  /**
   * Check if a stream exists by name
   */
  async streamExists(name: string): Promise<boolean> {
    // Wait for the streams list to be loaded and potentially refreshed
    await sleep(1000);
    const streamRow = this.getStreamByName(name);
    try {
      // Increase timeout to allow for API refetch and re-render
      await streamRow.waitFor({ state: 'visible', timeout: 10000 });
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Open the Add Camera dialog
   */
  async clickAddStream(): Promise<void> {
    await this.addStreamButton.waitFor({ state: 'visible', timeout: 5000 });
    await this.addStreamButton.click();
    await this.addCameraDialog.waitFor({ state: 'visible', timeout: 5000 });
  }

  /**
   * Add a camera by RTSP URL through Add Camera > Enter address manually.
   * Only name and URL are asked when adding; other settings keep their
   * defaults and are changed in Edit.
   */
  async addStream(config: { name: string; url: string }): Promise<void> {
    await this.clickAddStream();
    await this.addCameraDialog.locator('#add-camera-manual-link').click();
    await this.addCameraDialog.getByRole('button', { name: 'RTSP URL', exact: true }).click();
    await this.addCameraDialog.locator('#add-camera-manual-name').fill(config.name);
    await this.addCameraDialog.locator('#add-camera-main-url').fill(config.url);

    const isPostStreams = (response: any) =>
      response.request().method() === 'POST' && /\/api\/streams(\?|$)/.test(response.url());
    const submit = this.addCameraDialog.locator('#add-camera-submit');
    const created = this.page.waitForResponse(isPostStreams, { timeout: 60000 });
    await submit.click();

    // The URL is tested before adding; if the test fails, the button turns
    // into "Add anyway"
    const outcome = await Promise.race([
      created.then(() => 'created'),
      this.addCameraDialog.locator('#add-camera-submit:has-text("Add anyway")')
        .waitFor({ state: 'visible', timeout: 45000 }).then(() => 'untested'),
    ]);
    if (outcome === 'untested') {
      await submit.click();
    }
    const response = await created;
    if (!response.ok()) {
      const body = await response.text().catch(() => 'Unable to read response body');
      throw new Error(`Stream creation failed with status ${response.status()}: ${body}`);
    }
    await this.addCameraDialog.locator('[data-testid="add-camera-manual-added"]').waitFor({ state: 'visible', timeout: 10000 });
    await this.addCameraCloseButton.click();
    await this.addCameraDialog.waitFor({ state: 'detached', timeout: 5000 });
    await sleep(1000);
  }

  /**
   * Click edit button on a stream card. StreamCard buttons are icon-only
   * and expose their action through the `title` attribute.
   */
  async editStream(name: string): Promise<void> {
    const streamCard = this.getStreamByName(name);
    await streamCard.locator('button[title="Edit"]').first().click();
    await sleep(500);
  }

  /**
   * Click delete button on a stream card.
   */
  async deleteStream(name: string): Promise<void> {
    const streamCard = this.getStreamByName(name);
    await streamCard.locator('button[title="Delete"]').first().click();
    await sleep(500);
  }

  /**
   * Get stream status text from the card.
   */
  async getStreamStatus(name: string): Promise<string | null> {
    const streamCard = this.getStreamByName(name);
    // The status pill is the first rounded-full span next to the title.
    const statusBadge = streamCard.locator('span.rounded-full').first();
    return await statusBadge.textContent();
  }
}
