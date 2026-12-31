import { afterEach, describe, expect, it, vi } from 'vitest';
import * as settingsRepo from '../src/modules/admin-settings/admin-settings.repository.js';
import { updateDeliveryArea } from '../src/modules/admin-settings/admin-settings.service.js';
import { expandPincodes } from '../src/modules/admin-resources/hooks.delivery-zones.js';
import * as catalogueRepo from '../src/modules/catalogue/catalogue.repository.js';
import { checkServiceability } from '../src/modules/catalogue/catalogue.service.js';

afterEach(() => vi.restoreAllMocks());

describe('delivery zone PIN codes', () => {
  it('reads single codes, lists and ranges', () => {
    expect(expandPincodes('226001 - 226003, 226010\n226010')).toEqual([
      '226001',
      '226002',
      '226003',
      '226010',
    ]);
  });

  it.each(['22600', '226031-226001', '110001-226001', 'Lucknow'])('refuses %s', (text) => {
    expect(() => expandPincodes(`226001, ${text}`)).toThrow('Some PIN codes are not valid.');
  });
});

describe('delivering to zones only', () => {
  const setting = (zonesOnly: boolean) =>
    vi.spyOn(settingsRepo, 'getSettingsGroup').mockResolvedValue({ zonesOnly });

  it('refuses a PIN code outside every zone when it is on, and accepts it when it is off', async () => {
    vi.spyOn(catalogueRepo, 'findPincode').mockResolvedValue(null);
    setting(true);
    expect((await checkServiceability('400001')).serviceable).toBe(false);
    setting(false);
    expect((await checkServiceability('400001')).serviceable).toBe(true);
  });

  it('cannot be turned on while no zone has a PIN code', async () => {
    vi.spyOn(settingsRepo, 'countZonePincodes').mockResolvedValue(0);
    const save = vi.spyOn(settingsRepo, 'upsertSettingsGroup').mockResolvedValue(null);
    await expect(updateDeliveryArea(true, 'staff')).rejects.toThrow('Add PIN codes');
    expect(save).not.toHaveBeenCalled();
  });
});
