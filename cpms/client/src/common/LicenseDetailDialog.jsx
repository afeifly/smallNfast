import React, { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Grid from '@mui/material/Grid';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import MD5 from 'crypto-js/md5';
import QRCode from 'qrcode.react';
import API from './api';

function formatDateTime(value) {
  if (!value) return '-';
  const d = new Date(value);
  return isNaN(d.getTime()) ? String(value) : d.toLocaleString();
}

export default function LicenseDetailDialog({
  open,
  onClose,
  licenseDetail,
  showOwnerInfo = true,
  isAdmin = false,
  onLicenseUpdated,
  onNotify,
}) {
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  const lic = licenseDetail && licenseDetail.license;
  const cust = licenseDetail && licenseDetail.customer;
  const comp = licenseDetail && licenseDetail.company;
  const isBound = Boolean(lic && lic.imei && lic.imei !== 'null' && lic.imei !== 'undefined');
  const canvasId = lic ? `license-qr-canvas-${lic.id}` : 'license-qr-canvas';

  function handleClose() {
    setResetConfirmOpen(false);
    if (onClose) onClose();
  }

  function handleDownloadQR(id) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.font = '2px Arial';
    ctx.fillStyle = 'black';
    ctx.fillText(id, 4, 39);
    const url = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.download = `${id}.png`;
    link.href = url;
    link.click();
  }

  function handleResetLicenseImei() {
    if (!lic) return;
    const id = lic.id;
    API.put(`license/${id}/reset-imei`)
      .then((res) => {
        setResetConfirmOpen(false);
        if (onLicenseUpdated) onLicenseUpdated(res.data);
        if (onNotify) onNotify(`License ${id} IMEI cleared`);
      })
      .catch((err) => {
        setResetConfirmOpen(false);
        const msg =
          (err.response && err.response.data && err.response.data.message) ||
          `Failed to reset license ${id}`;
        if (onNotify) onNotify(msg);
      });
  }

  const md5Value = lic ? MD5(`this_is_license_salt/${lic.id}`).toString() : '';
  const qrValue = lic ? `license/${lic.id}/${md5Value}` : '';

  return (
    <>
      <Dialog
        maxWidth="md"
        fullWidth
        open={open}
        onClose={handleClose}
        aria-labelledby="license-detail-dialog-title"
      >
        <DialogTitle id="license-detail-dialog-title">
          License Detail &amp; QR-Code
        </DialogTitle>
        <DialogContent dividers>
          {lic && (
            <Grid container spacing={2}>
              <Grid
                item
                xs={12}
                md={4}
                sx={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'flex-start',
                }}
              >
                <Typography variant="subtitle1" sx={{ fontWeight: 'bold', mb: 1 }}>
                  {lic.id}
                </Typography>
                <Box
                  sx={{
                    display: 'flex',
                    gap: 1,
                    mb: 1.5,
                    flexWrap: 'wrap',
                    justifyContent: 'center',
                  }}
                >
                  <Chip
                    size="small"
                    label={isBound ? 'Bound' : 'Unbound'}
                    color={isBound ? 'warning' : 'success'}
                  />
                  <Chip
                    size="small"
                    label={lic.active === 1 ? 'Active' : 'Inactive'}
                    color={lic.active === 1 ? 'primary' : 'default'}
                  />
                  {lic.app && <Chip size="small" label={lic.app} variant="outlined" />}
                </Box>
                <QRCode
                  id={canvasId}
                  value={qrValue}
                  size={200}
                  fgColor="#000000"
                  includeMargin={true}
                />
                <Button
                  variant="outlined"
                  size="small"
                  sx={{ mt: 1.5 }}
                  onClick={() => handleDownloadQR(lic.id)}
                >
                  Download QR
                </Button>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ mt: 1, wordBreak: 'break-all', textAlign: 'center' }}
                >
                  {qrValue}
                </Typography>
              </Grid>
              <Grid item xs={12} md={8}>
                <Typography variant="subtitle2" color="primary" sx={{ mb: 0.5 }}>
                  License Information
                </Typography>
                <Table size="small" sx={{ mb: showOwnerInfo ? 2 : 0 }}>
                  <TableBody>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold', width: 160 }}>License ID</TableCell>
                      <TableCell>{lic.id}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>App</TableCell>
                      <TableCell>{lic.app || '-'}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Authorization</TableCell>
                      <TableCell>{lic.auth || '-'}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Sensor List</TableCell>
                      <TableCell>{lic.sensorlist || '-'}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Exclude Sensor List</TableCell>
                      <TableCell>{lic.excludesensorlist || '-'}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Bound IMEI</TableCell>
                      <TableCell>{isBound ? lic.imei : 'Unbound (NULL)'}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Active</TableCell>
                      <TableCell>
                        {lic.active === 1 ? 'Yes (1)' : `No (${lic.active})`}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Created At</TableCell>
                      <TableCell>{formatDateTime(lic.createdAt)}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Updated At</TableCell>
                      <TableCell>{formatDateTime(lic.updatedAt)}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>

                {showOwnerInfo && (
                  <>
                    <Typography variant="subtitle2" color="primary" sx={{ mb: 0.5 }}>
                      Customer Information
                    </Typography>
                    <Table size="small" sx={{ mb: 2 }}>
                      <TableBody>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold', width: 160 }}>Username</TableCell>
                          <TableCell>{cust ? cust.username : '-'}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Customer ID</TableCell>
                          <TableCell>{cust ? cust.id : lic.customerId || '-'}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Active</TableCell>
                          <TableCell>
                            {cust
                              ? cust.active === 1
                                ? 'Yes (1)'
                                : `No (${cust.active})`
                              : '-'}
                          </TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Created At</TableCell>
                          <TableCell>{cust ? formatDateTime(cust.createdAt) : '-'}</TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>

                    <Typography variant="subtitle2" color="primary" sx={{ mb: 0.5 }}>
                      Company Information
                    </Typography>
                    <Table size="small">
                      <TableBody>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold', width: 160 }}>
                            Company Name
                          </TableCell>
                          <TableCell>{comp ? comp.companyname : '-'}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Company ID</TableCell>
                          <TableCell>{comp ? comp.id : '-'}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Contact</TableCell>
                          <TableCell>{comp ? comp.contact || '-' : '-'}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Phone</TableCell>
                          <TableCell>{comp ? comp.phone || '-' : '-'}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Email</TableCell>
                          <TableCell>{comp ? comp.email || '-' : '-'}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Address</TableCell>
                          <TableCell>{comp ? comp.address || '-' : '-'}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 'bold' }}>Active</TableCell>
                          <TableCell>
                            {comp
                              ? comp.active === 1
                                ? 'Yes (1)'
                                : `No (${comp.active})`
                              : '-'}
                          </TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                  </>
                )}
              </Grid>
            </Grid>
          )}
        </DialogContent>
        <DialogActions>
          {isAdmin && isBound && (
            <Button color="warning" onClick={() => setResetConfirmOpen(true)}>
              Reset License (Clear IMEI)
            </Button>
          )}
          <Button onClick={handleClose} autoFocus>
            Close
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={resetConfirmOpen}
        onClose={() => setResetConfirmOpen(false)}
        aria-labelledby="reset-imei-dialog-title"
      >
        <DialogTitle id="reset-imei-dialog-title">Confirm Reset License</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            {lic
              ? `Clear bound IMEI ("${lic.imei}") for license ${lic.id}? The license will return to Unbound status and can be bound to a new device.`
              : ''}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setResetConfirmOpen(false)} autoFocus>
            Cancel
          </Button>
          <Button color="warning" onClick={handleResetLicenseImei}>
            Confirm Reset
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
