// Shared browser-test helpers for controls that now live in the settings dialog (profile · AI · Notion · data).
'use strict';
async function openSettings(page,tab='profile'){
 if(!await page.evaluate(()=>!!document.getElementById('settings')?.open))await page.click('#settingsBtn');
 await page.click(`#settingsTabs [data-settings-tab="${tab}"]`);
 await page.waitForSelector({profile:'#profileSettings',ai:'#aiSettings',notion:'#notionSettings',data:'#dataSettings'}[tab]);
}
async function closeSettings(page){if(await page.evaluate(()=>!!document.getElementById('settings')?.open))await page.click('#settingsBack')}
async function importFile(page,file){await openSettings(page,'data');await page.setInputFiles('#importData',file)}
async function clickExport(page){await openSettings(page,'data');await page.click('#exportData')}
/** M2 restore: after importFile, read the preview, pick conflicts ({index:'backup'}) and the profile option, confirm.
    Returns {preview, status}: the preview text before confirming and the result message. */
async function confirmRestore(page,{conflicts={},takeProfile=false}={}){
 await page.waitForSelector('#restoreConfirm');const preview=await page.textContent('#restorePreview');
 for(const [i,v] of Object.entries(conflicts))await page.check(`#conflict-${i} input[value="${v}"]`);
 if(takeProfile)await page.check('#restoreProfile');
 await page.click('#restoreConfirm');await page.waitForSelector('#dataStatus.saved, #dataStatus.msg');
 return {preview,status:await page.textContent('#dataStatus')};
}
module.exports={openSettings,closeSettings,importFile,clickExport,confirmRestore};
