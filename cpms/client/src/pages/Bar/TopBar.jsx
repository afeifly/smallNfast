import React from 'react';
import { useEffect } from 'react';
import AppBar from '@mui/material/AppBar';
import Toolbar from '@mui/material/Toolbar';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import { useNavigate } from "react-router-dom"
import MenuItem from '@mui/material/MenuItem';
import Menu from '@mui/material/Menu';
import Divider from '@mui/material/Divider';
import List from '@mui/material/List';
import Paper from '@mui/material/Paper';
import ListItem from '@mui/material/ListItem';
import Box from '@mui/material/Box';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Grid from '@mui/material/Grid';
import ListIcon from '@mui/icons-material/List';
import SearchIcon from '@mui/icons-material/Search';
import AccountCircle from '@mui/icons-material/AccountCircle';
import TextField from '@mui/material/TextField';
import Autocomplete from '@mui/material/Autocomplete';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Snackbar from '@mui/material/Snackbar';
import Chip from '@mui/material/Chip';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';

import API from '../../common/api';
import MD5 from "crypto-js/md5";
import QRCode from 'qrcode.react';


import Cookies from 'js-cookie';
import * as Constant from '../../common/Constant';
import { ListItemSecondaryAction } from '@mui/material';
import Logo from "../../common/img/Logo_SUTO.png";
import Icon from '@mui/material/Icon';



var searchTxt;
export default function TopBar(props) {
  const navigate = useNavigate();
  const [state, setState] = React.useState({
    menuOpen: false,
  });
  const [username, setUsername] = React.useState("");
  const [userRole, setUserRole] = React.useState(0);
  const [isLogin, setLogin] = React.useState(false);
  const [anchorEl, setAnchorEl] = React.useState(null);
  const menuId = 'primary-search-account-menu';
  const profileOpen = Boolean(anchorEl);
  const [allCompanys, setAllCompanys] = React.useState([]);
  const [searchInput, setSearchInput] = React.useState('');
  const [searchCompany, setSearchCompany] = React.useState(null);
  const [autoCompleteValue, setAutoCompleteValue] = React.useState(null);
  const [errOpen, setErrOpen] = React.useState(false);
  const [errMsg, setErrMsg] = React.useState('');


  const [oldpsw, setOldpsw] = React.useState('');
  const [newpsw, setNewpsw] = React.useState('');
  const [newpswc, setNewpswc] = React.useState('');
  const [updatePswOpen, setUpdatePswOpen] = React.useState(false);
  const [licenseDetailOpen, setLicenseDetailOpen] = React.useState(false);
  const [licenseDetail, setLicenseDetail] = React.useState(null);
  const [resetConfirmOpen, setResetConfirmOpen] = React.useState(false);

  const noBorderTextFieldstyle = {
    "& .MuiOutlinedInput-root": {
      "&.Mui-focused fieldset": {
        borderWidth: "0px"
      }
    }
  }
  useEffect(() => {
    checkStatus();
    loadAllCompany();
  }, []);
  function handleNewpswcChange(event) {
    setNewpswc(event.target.value);
  }
  function handleNewpswChange(event) {
    setNewpsw(event.target.value);
  }
  function handleOldpswChange(event) {
    setOldpsw(event.target.value);
  }
  function handleUpdatePswClose() {
    setUpdatePswOpen(false);
  }
  function handleUpdateOKConfirm() {
    setUpdatePswOpen(false);
    if(newpsw === newpswc){
      API.put(`users/${username}`,{
        oldpsw: oldpsw,
        newpsw: newpsw 
      })
      .then(res => {
       handleLogout(); 
      }).catch(() => {

      setErrOpen(true);
      setErrMsg('Modify password fail.');
      })
    }else{
      setErrOpen(true);
      setErrMsg('The new password entered twice is different.');
    }

  }
  function handleErrClose(){
    setErrOpen(false);
  }
  function handleLicenseDetailClose() {
    setLicenseDetailOpen(false);
    setResetConfirmOpen(false);
  }
  function handleDownloadLicenseQR(id) {
    const canvas = document.getElementById("topbar-qr-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.font = "2px Arial";
    ctx.fillStyle = "black";
    ctx.fillText(id, 4, 39);
    const url = canvas.toDataURL("image/png");
    const link = document.createElement('a');
    link.download = `${id}.png`;
    link.href = url;
    link.click();
  }
  function formatDateTime(value) {
    if (!value) return '-';
    const d = new Date(value);
    return isNaN(d.getTime()) ? String(value) : d.toLocaleString();
  }
  function handleResetLicenseImei() {
    if (!licenseDetail || !licenseDetail.license) return;
    const id = licenseDetail.license.id;
    API.put(`license/${id}/reset-imei`)
      .then(res => {
        setLicenseDetail(res.data);
        setResetConfirmOpen(false);
        setErrMsg(`License ${id} IMEI cleared`);
        setErrOpen(true);
      })
      .catch(err => {
        setResetConfirmOpen(false);
        setErrMsg(
          (err.response && err.response.data && err.response.data.message) ||
          `Failed to reset license ${id}`
        );
        setErrOpen(true);
      });
  }

  function handleAutocomplete(event, newValue) {
    if (newValue && typeof newValue === 'object') {
      setSearchCompany(newValue);
      setSearchInput(newValue.label || '');
    } else if (typeof newValue === 'string') {
      setSearchCompany(null);
      setSearchInput(newValue);
    } else {
      setSearchCompany(null);
      setSearchInput('');
    }
  }
  function handleAutocompleteInputChange(event, newInputValue, reason) {
    setSearchInput(newInputValue || '');
    if (reason === 'input' || reason === 'clear') {
      setSearchCompany(null);
    }
  }
  function loadAllCompany() {
    API.get(`company/allnames`)
      .then(res => {
        const companyArr = (res.data || []).map(tmpCompany => ({
          id: tmpCompany.id,
          label: tmpCompany.companyname || ''
        }));
        setAllCompanys(companyArr);
      }).catch(() => {
      })
  }
  function checkStatus() {
    var user = Cookies.get(Constant.COOKIE_USERNAME);
    if (user == null) {
      setLogin(false);
      navigate(Constant.HREF_LOGIN);
    } else {
      setUsername(user);
      setUserRole(Cookies.get(Constant.COOKIE_ROLE));
      setLogin(true);
    }
  }
  function handleSearch(event) {
    if (event && event.preventDefault) {
      event.preventDefault();
    }
    const trimmedInput = (searchInput || '').trim();

    if (/^\d{16}$/.test(trimmedInput)) {
      API.get(`license/${trimmedInput}`)
        .then(res => {
          setLicenseDetail(res.data);
          setLicenseDetailOpen(true);
        })
        .catch(err => {
          setErrMsg(
            (err.response && err.response.data && err.response.data.message) ||
            `License ${trimmedInput} not found`
          );
          setErrOpen(true);
        });
      return;
    }

    const matchedCompany =
      searchCompany && typeof searchCompany === 'object' && searchCompany.id
        ? searchCompany
        : allCompanys.find(c => c.label.trim().toLowerCase() === trimmedInput.toLowerCase());

    if (matchedCompany) {
      if (props.query4Company) {
        props.query4Company(matchedCompany.id, matchedCompany.label);
      } else {
        navigate(Constant.HREF_SENSORS, {
          state: {
            searchFor: Constant.SENSOR_SEARCH_BY_COMPANY,
            searchKey: matchedCompany.id,
          }
        });
      }
      setSearchInput('');
      setSearchCompany(null);
    } else if (trimmedInput) {
      if (props.query4SN) {
        props.query4SN(trimmedInput);
      } else {
        navigate(Constant.HREF_SENSORS, {
          state: {
            searchFor: Constant.SENSOR_SEARCH_BY_SN,
            searchKey: trimmedInput,
          }
        });
      }
    }
  }

  function handleShowCompanys() {
  }
  function handleShowCustomers() {
  }
  function handleShowSensors() {
  }

  function handleShowUserM() {
  }
  function handleProfileMenuOpen(event) {
    setAnchorEl(event.currentTarget);
  }
  function handleProfileMenuClose() {
    setAnchorEl(null);
  }
  function handleLogout() {
    Cookies.remove(Constant.COOKIE_USERNAME);
    Cookies.remove(Constant.COOKIE_TOKEN);
    Cookies.remove(Constant.COOKIE_ROLE);
    navigate(Constant.HREF_LOGIN);
  }
  function handleModify() {
    setUpdatePswOpen(true);
  }
  function handleManagerUser(){
    navigate(Constant.HREF_MANAGER);
  }

  function keyPress(e) {
    if (e.keyCode === 13) {
      //search and refresh licenses
      if (searchTxt !== null && searchTxt !== '') {
        props.searchLicense(searchTxt);
      }

    }
  }
  function handleKWChange(e) {
    searchTxt = e.target.value;
  }
  const toggleDrawer = (open) => event => {

    if (event.type === 'keydown' && (event.key === 'Tab' || event.key === 'Shift')) {
      return;
    }
    setState({ ...state, menuOpen: open });
  };
  const sideList = (
    <div
      // role="presentation"
      onClick={toggleDrawer(false)}
      onKeyDown={toggleDrawer(false)}
    >
      <List>
        <ListItem button
          disabled={isLogin}
          onClick={handleShowCompanys}
        >
          <ListItemIcon><ListIcon /></ListItemIcon>
          <ListItemText primary="Companys" />
        </ListItem>
        <ListItem button
          disabled={!props.isLogin}
          onClick={handleShowCustomers}
        >
          <ListItemIcon><ListIcon /></ListItemIcon>
          <ListItemText primary="Customers" />
        </ListItem>

        <ListItem button
          disabled={!props.isLogin}
          onClick={handleShowSensors}
        >
          <ListItemIcon><ListIcon /></ListItemIcon>
          <ListItemText primary="Sensors" />
        </ListItem>

      </List>
      <Divider />
      <List>
        <ListItem button
          disabled={!props.isLogin || props.username !== "admin"}
          onClick={handleShowUserM}

        >
          <ListItemIcon><AccountCircle /></ListItemIcon>
          <ListItemText primary="User Manage" />
        </ListItem>
      </List>
    </div>
  );


  return (
    <Box sx={{ flexGrow: 1 }}>


      <AppBar position="static"
        sx={{ backgroundColor: "#229C73", color: "#ffdd22" }}
      >
        <Toolbar>
          {/* <IconButton
            edge="start"
            color="inherit"
            aria-label="open drawer"
            onClick={toggleDrawer(true)}
          >
            <MenuIcon />
          </IconButton> */}
          <Icon sx={{width: "96px"}}
          >
        <img src={Logo}  width={84}/>
        </Icon>
          <Typography variant="h6" noWrap width={800}>
            Customer-Product Manager
          </Typography>

          <Grid
            container
            direction="row"
            justifyContent="flex-end"
          >
            {/* <Autocomplete
              // {...defaultProps}
              options={allCompanys}
              id="disable-close-on-select"
              disableCloseOnSelect
              sx={{
                width: 180,
              }}
              renderInput={(params) => (
                <TextField {...params} label="Company"
                  InputLabelProps={{
                    style: { color: '#ffdd22' }
                  }}
                  variant="standard" />
              )}
            />

            <Autocomplete
              // {...defaultProps}
              options={allCompanys}
              id="disable-close-on-select"
              disableCloseOnSelect
              sx={{
                width: 180,
              }}
              renderInput={(params) => (
                <TextField {...params} label="Manufacturing Year"
                  InputLabelProps={{
                    style: { color: '#ffdd22' }
                  }}
                  variant="standard" />
              )}
            /> */}






            <Paper
              component="form"
              onSubmit={handleSearch}
              sx={{ display: 'flex', alignItems: 'center', width: 300 }}
            >


              <Autocomplete
                freeSolo
                options={allCompanys}
                value={searchCompany}
                inputValue={searchInput}
                disabled={!isLogin}
                sx={{ display: 'flex', alignItems: 'center', width: 300 }}
                getOptionLabel={(option) => (typeof option === 'string' ? option : option.label || '')}
                isOptionEqualToValue={(option, value) => option.id === value.id}
                renderOption={(optionProps, option) => (
                  <li {...optionProps} key={option.id}>
                    {option.label}
                  </li>
                )}
                onChange={handleAutocomplete}
                onInputChange={handleAutocompleteInputChange}
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label="Company or Sensor ID"
                    sx={noBorderTextFieldstyle}
                  />
                )}
              />



              <IconButton type="submit" sx={{}} aria-label="search"
                disabled={!isLogin}
              >
                <SearchIcon />
              </IconButton>


            </Paper>



            <IconButton
              sx={{ p: '10px' }}
              edge="end"
              aria-label="account of current user"
              aria-controls={menuId}
              aria-haspopup="true"
              onClick={handleProfileMenuOpen}
              color="inherit"
              disabled={!isLogin}
            >
              <AccountCircle />
            </IconButton>
            <Menu
              id="menu-appbar"
              anchorEl={anchorEl}
              anchorOrigin={{
                vertical: 'top',
                horizontal: 'right',
              }}
              keepMounted
              transformOrigin={{
                vertical: 'top',
                horizontal: 'right',
              }}
              open={profileOpen}
              onClose={handleProfileMenuClose}
            >
              <MenuItem >Hi {username} </MenuItem>
              <MenuItem onClick={handleModify}>Modify Password</MenuItem>
              {userRole==='1'?<MenuItem onClick={handleManagerUser}>User Manager</MenuItem>:''}
              <MenuItem onClick={handleLogout}>Logout</MenuItem>
            </Menu>
          </Grid>
        </Toolbar>


      </AppBar>

      <Dialog
        open={updatePswOpen}
        onClose={handleUpdatePswClose}
        aria-labelledby="alert-dialog-title"
        aria-describedby="alert-dialog-description"
      >
        <DialogTitle id="alert-dialog-title">
          {'Update password'}
        </DialogTitle>
        <DialogContent>

          <TextField
            margin="dense"
            value={oldpsw}
            type='password'
            onChange={handleOldpswChange}
            label="Old password"
            fullWidth
            variant="standard"
          />
          <TextField
            margin="dense"
            type='password'
            value={newpsw}
            onChange={handleNewpswChange}
            label="New password"
            fullWidth
            variant="standard"
          />
          <TextField
            margin="dense"
            type='password'
            value={newpswc}
            onChange={handleNewpswcChange}
            label="Password confirm"
            fullWidth
            variant="standard"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={handleUpdatePswClose}>Cancel</Button>
          <Button onClick={handleUpdateOKConfirm}>
            {'Update'}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        maxWidth="md"
        fullWidth
        open={licenseDetailOpen}
        onClose={handleLicenseDetailClose}
        aria-labelledby="license-detail-dialog-title"
      >
        <DialogTitle id="license-detail-dialog-title">
          License Detail &amp; QR-Code
        </DialogTitle>
        <DialogContent dividers>
          {licenseDetail && licenseDetail.license && (() => {
            const lic = licenseDetail.license;
            const cust = licenseDetail.customer;
            const comp = licenseDetail.company;
            const isBound = Boolean(lic.imei && lic.imei !== 'null' && lic.imei !== 'undefined');
            const md5Value = MD5(`this_is_license_salt/${lic.id}`).toString();
            const qrValue = `license/${lic.id}/${md5Value}`;
            return (
              <Grid container spacing={2}>
                <Grid item xs={12} md={4} sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start' }}>
                  <Typography variant="subtitle1" sx={{ fontWeight: 'bold', mb: 1 }}>
                    {lic.id}
                  </Typography>
                  <Box sx={{ display: 'flex', gap: 1, mb: 1.5, flexWrap: 'wrap', justifyContent: 'center' }}>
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
                    id="topbar-qr-canvas"
                    value={qrValue}
                    size={200}
                    fgColor="#000000"
                    includeMargin={true}
                  />
                  <Button
                    variant="outlined"
                    size="small"
                    sx={{ mt: 1.5 }}
                    onClick={() => handleDownloadLicenseQR(lic.id)}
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
                  <Table size="small" sx={{ mb: 2 }}>
                    <TableBody>
                      <TableRow><TableCell sx={{ fontWeight: 'bold', width: 160 }}>License ID</TableCell><TableCell>{lic.id}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>App</TableCell><TableCell>{lic.app || '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Authorization</TableCell><TableCell>{lic.auth || '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Sensor List</TableCell><TableCell>{lic.sensorlist || '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Exclude Sensor List</TableCell><TableCell>{lic.excludesensorlist || '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Bound IMEI</TableCell><TableCell>{isBound ? lic.imei : 'Unbound (NULL)'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Active</TableCell><TableCell>{lic.active === 1 ? 'Yes (1)' : `No (${lic.active})`}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Created At</TableCell><TableCell>{formatDateTime(lic.createdAt)}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Updated At</TableCell><TableCell>{formatDateTime(lic.updatedAt)}</TableCell></TableRow>
                    </TableBody>
                  </Table>

                  <Typography variant="subtitle2" color="primary" sx={{ mb: 0.5 }}>
                    Customer Information
                  </Typography>
                  <Table size="small" sx={{ mb: 2 }}>
                    <TableBody>
                      <TableRow><TableCell sx={{ fontWeight: 'bold', width: 160 }}>Username</TableCell><TableCell>{cust ? cust.username : '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Customer ID</TableCell><TableCell>{cust ? cust.id : (lic.customerId || '-')}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Active</TableCell><TableCell>{cust ? (cust.active === 1 ? 'Yes (1)' : `No (${cust.active})`) : '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Created At</TableCell><TableCell>{cust ? formatDateTime(cust.createdAt) : '-'}</TableCell></TableRow>
                    </TableBody>
                  </Table>

                  <Typography variant="subtitle2" color="primary" sx={{ mb: 0.5 }}>
                    Company Information
                  </Typography>
                  <Table size="small">
                    <TableBody>
                      <TableRow><TableCell sx={{ fontWeight: 'bold', width: 160 }}>Company Name</TableCell><TableCell>{comp ? comp.companyname : '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Company ID</TableCell><TableCell>{comp ? comp.id : '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Contact</TableCell><TableCell>{comp ? (comp.contact || '-') : '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Phone</TableCell><TableCell>{comp ? (comp.phone || '-') : '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Email</TableCell><TableCell>{comp ? (comp.email || '-') : '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Address</TableCell><TableCell>{comp ? (comp.address || '-') : '-'}</TableCell></TableRow>
                      <TableRow><TableCell sx={{ fontWeight: 'bold' }}>Active</TableCell><TableCell>{comp ? (comp.active === 1 ? 'Yes (1)' : `No (${comp.active})`) : '-'}</TableCell></TableRow>
                    </TableBody>
                  </Table>
                </Grid>
              </Grid>
            );
          })()}
        </DialogContent>
        <DialogActions>
          {String(userRole) === '1' &&
            licenseDetail &&
            licenseDetail.license &&
            licenseDetail.license.imei &&
            licenseDetail.license.imei !== 'null' &&
            licenseDetail.license.imei !== 'undefined' && (
              <Button color="warning" onClick={() => setResetConfirmOpen(true)}>
                Reset License (Clear IMEI)
              </Button>
            )}
          <Button onClick={handleLicenseDetailClose} autoFocus>
            Close
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={resetConfirmOpen}
        onClose={() => setResetConfirmOpen(false)}
        aria-labelledby="reset-imei-dialog-title"
      >
        <DialogTitle id="reset-imei-dialog-title">
          Confirm Reset License
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            {licenseDetail && licenseDetail.license
              ? `Clear bound IMEI ("${licenseDetail.license.imei}") for license ${licenseDetail.license.id}? The license will return to Unbound status and can be bound to a new device.`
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
<Snackbar
        anchorOrigin={{
          vertical: 'bottom',
          horizontal: 'center',
        }}
        open={errOpen}
        autoHideDuration={6000}
        onClose={handleErrClose}
        message={<span>{errMsg}</span>}
      />


      {/* <Drawer open={state.menuOpen} onClose={toggleDrawer(false)}>
        {sideList}
      </Drawer> */}

    </Box>
  );
}
