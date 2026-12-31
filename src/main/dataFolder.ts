import { app } from 'electron'
import { join } from 'node:path'

// Electron names the data folder after the app, so renaming the browser from Casement to
// Fanlight would have started everyone on an empty profile. It keeps its first name instead:
// moving it could lose sign-ins, and an older version could no longer find it.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', join(app.getPath('appData'), 'Casement'))
}
