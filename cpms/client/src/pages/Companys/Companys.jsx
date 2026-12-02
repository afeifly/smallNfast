import React, { useState, useEffect, useRef } from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Paper from '@mui/material/Paper';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Autocomplete from '@mui/material/Autocomplete';
import Snackbar from '@mui/material/Snackbar';
import IconButton from '@mui/material/IconButton';
import Breadcrumbs from '@mui/material/Breadcrumbs';
import Typography from '@mui/material/Typography';
import Fab from '@mui/material/Fab';
import { useNavigate } from "react-router-dom"
import PeopleOutlineIcon from '@mui/icons-material/PeopleOutline';
import DeviceHubIcon from '@mui/icons-material/DeviceHub';
import EditIcon from '@mui/icons-material/Edit';
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import InputAdornment from '@mui/material/InputAdornment';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Tooltip from '@mui/material/Tooltip';
import { Grid } from '@mui/material';
import TablePagination from '@mui/material/TablePagination';


import TopBar from '../Bar/TopBar';
import API from '../../common/api';
import * as Constant from '../../common/Constant';
import Cookies from 'js-cookie';

export default function Companys(props) {


  const defaultValuePerPage = 10
  const valuesPerPage = [defaultValuePerPage, 50, 200];
  const [totalRows, setTotalRows] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(defaultValuePerPage);
  const [page, setPage] = useState(0);

  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [contactOpen, setContactOpen] = useState(false);
  const [addCompanyOpen, setAddCompanyOpen] = useState(false);
  const [contact, setContact] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [editCompanyId, setEditCompanyId] = useState(null);
  const [newCompanyName, setNewCompanyName] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [newContact, setNewContact] = useState("");
  const [newContactPhone, setNewContactPhone] = useState("");
  const [newContactEmail, setNewContactEmail] = useState("");
  const [dialogForEdit, setDialogForEdit] = useState(false);
  const [allCompanies, setAllCompanies] = useState([]);
  const [filterKeyword, setFilterKeyword] = useState('');
  const filterTimerRef = useRef(null);


  const [deleteInfo, setDeleteInfo] = useState('');
  const [deleteKey, setDeleteKey] = useState(null);
  const [confirmDOpen, setConfirmDOpen] = useState(false);
  const [dupConfirmOpen, setDupConfirmOpen] = useState(false);
  const [errOpen, setErrOpen] = useState(false);
  const [errMsg, setErrMsg] = useState("Err");

  useEffect(() => {
    loadCompany(0, rowsPerPage, '');
    return () => {
      if (filterTimerRef.current) clearTimeout(filterTimerRef.current);
    };
  }, []);


  function handleCloseDialog() {
    setContactOpen(false);
    setAddCompanyOpen(false);
    setConfirmDOpen(false);
    setDupConfirmOpen(false);

  }

  function loadCompany(offset, limit, keyword = filterKeyword) {
    API.post(`company/page`, {
      offset: offset,
      limit: limit,
      keyword: keyword
    })
      .then(res => {
        setTotalRows(res.data.count);
        setRows(res.data.rows);
      }).catch(() => {
      })
  }

  function handleFilterChange(event) {
    const value = event.target.value;
    setFilterKeyword(value);
    if (filterTimerRef.current) clearTimeout(filterTimerRef.current);
    filterTimerRef.current = setTimeout(() => {
      setPage(0);
      loadCompany(0, rowsPerPage, value);
    }, 250);
  }

  function handleClearFilter() {
    if (filterTimerRef.current) clearTimeout(filterTimerRef.current);
    setFilterKeyword('');
    setPage(0);
    loadCompany(0, rowsPerPage, '');
  }

  function loadAllCompanyNames() {
    API.get(`company/allnames`)
      .then(res => {
        setAllCompanies(res.data || []);
      }).catch(() => {
      })
  }

  const handleChangePage = (event, value) => {
    setPage(value);
    loadCompany(value * rowsPerPage, rowsPerPage);
  }
  function handleChangeRowsPerPage(event) {
    const newValuesPerPage = event.target.value;
    setRowsPerPage(newValuesPerPage)
    setPage(0);
    loadCompany(0, newValuesPerPage);
  }

  function handleErrClose() {
    setErrOpen(false)
  }
  function handleClickOK() {
    if (isDuplicateName) {
      setDupConfirmOpen(true);
      return;
    }
    submitCompany();
  }

  function submitCompany() {
    console.log(`c:${newCompanyName} a:${newAddress} p:${newContact} p: ${newContactPhone} m: ${newContactEmail}`);

    if (dialogForEdit) {
      API.put(`company`, {
        id: editCompanyId,
        companyname: newCompanyName,
        address: newAddress,
        contact: newContact,
        email: newContactEmail,
        phone: newContactPhone
      }
      ).then(res => {
        handleCloseDialog();
        loadCompany(page * rowsPerPage, rowsPerPage);
      }).catch(() => {
        setDupConfirmOpen(false);
        setErrOpen(true)
        setErrMsg(`Update company ${newCompanyName} fail`);
      })
    } else {
      API.post(`company`, {
        companyname: newCompanyName,
        address: newAddress,
        contact: newContact,
        email: newContactEmail,
        phone: newContactPhone
      }
      ).then(res => {
        handleCloseDialog();
        loadCompany(0, rowsPerPage);
      }).catch(() => {
        setDupConfirmOpen(false);
        setErrOpen(true)
        setErrMsg(`Create company ${newCompanyName} fail`);
      })
    }

  }
  function openContact(contact, phone, email) {
    setContactOpen(true);
    setContactPhone(phone);
    setContact(contact);
    setContactEmail(email);

  }
  function handleCompanyContactChange(event) {
    setNewContact(event.target.value);
  }
  function handleCompanyAddressChange(event) {
    setNewAddress(event.target.value);
  }
  function handleContactPhoneChange(event) {
    setNewContactPhone(event.target.value);
  }
  function handleContactEmailChange(event) {
    setNewContactEmail(event.target.value);
  }
  function handleShowCustomer(companyId, companyName) {
    navigate(Constant.HREF_CUSTOMERS, {
      state: {
        companyId: companyId,
        companyName: companyName,
      }
    });
  }
  function handleClickAddCompany() {

    setNewCompanyName('');
    setNewContact('');
    setNewContactEmail('');
    setNewContactPhone('');
    setNewAddress('');
    setEditCompanyId(null);
    setDialogForEdit(false);
    setAddCompanyOpen(true);
    loadAllCompanyNames();
  }
  function handleDelete(id,name) {
    setDeleteInfo(`Company ${name}`);
    setDeleteKey(id);
    setConfirmDOpen(true);
  }
  function execDelete() {
    console.log(`Delete key = ${deleteKey}`);
    API.delete(`company/${deleteKey}`).then(res => {
      handleCloseDialog();
      setAddCompanyOpen(false);
      loadCompany(0, rowsPerPage);
    }).catch(() => {
      setErrOpen(true)
      setErrMsg(`Delete company fail`);
    })
  }
  function handleClickEditCompany(company) {
    setDialogForEdit(true);
    setAddCompanyOpen(true);
    loadAllCompanyNames();
    console.log(`${company.id} ${company.companyname} ${company.contact} ${company.phone} ${company.email} ${company.address}`);
    setEditCompanyId(company.id);
    setNewCompanyName(company.companyname);
    setNewContact(company.contact);
    setNewContactEmail(company.email);
    setNewContactPhone(company.phone);
    setNewAddress(company.address);
  }

  const existingCompanyNames = Array.from(
    new Set(
      allCompanies
        .filter(c => c.companyname && (!dialogForEdit || c.id !== editCompanyId))
        .map(c => c.companyname)
    )
  );
  const trimmedCompanyName = (newCompanyName || '').trim().toLowerCase();
  const isDuplicateName =
    trimmedCompanyName.length > 0 &&
    existingCompanyNames.some(name => name.trim().toLowerCase() === trimmedCompanyName);
  function handleShowSensor(companyId, companyName) {

    navigate(Constant.HREF_SENSORS, {
      state: {
        searchFor: Constant.SENSOR_SEARCH_BY_COMPANY,
        searchKey: companyId,
      }
    });
  }


  return (
    <Paper >
      <TopBar />

      <Grid
        // spacing={2}
        container
        direction="row"
        justifyContent="flex-start"
        alignItems="center"
      >
        <Breadcrumbs
          sx={{ m: 2 }}
          aria-label="breadcrumb">
          <Typography color="text.primary">Companys</Typography>
        </Breadcrumbs>

        <TextField
          size="small"
          placeholder="Filter company or contact..."
          value={filterKeyword}
          onChange={handleFilterChange}
          sx={{ my: 1.5, ml: 1, width: 260 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
            endAdornment: filterKeyword ? (
              <InputAdornment position="end">
                <IconButton size="small" aria-label="clear filter" onClick={handleClearFilter}>
                  <ClearIcon fontSize="small" />
                </IconButton>
              </InputAdornment>
            ) : null,
          }}
        />

        <Tooltip title="Add company">
          <Fab
            sx={{
              position: "fixed",
              bottom: (theme) => theme.spacing(2),
              right: (theme) => theme.spacing(2),
              backgroundColor: "#ffdd22"
            }}
            onClick={handleClickAddCompany}
          >
            <AddIcon />
          </Fab>
        </Tooltip>
      </Grid>

      <Table
      >
        <TableHead>
          <TableRow>
            <TableCell align="center">Company</TableCell>
            <TableCell align="left">Contact</TableCell>
            <TableCell align="left">Address</TableCell>
            {/* <TableCell align="left">Email</TableCell> */}
            {/* <TableCell align="left">Phone</TableCell> */}
            <TableCell align="left">Action</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(row => (
            <TableRow key={row.id}>

              <TableCell align="center">{row.companyname}</TableCell>
              <TableCell align="left">
                <Button variant="text"
                  onClick={() => openContact(row.contact, row.phone, row.email)}
                >
                  {row.contact}
                </Button>
              </TableCell>
              <TableCell align="left">{row.address}</TableCell>
              <TableCell align="left">
                <Tooltip title="Customers">
                  <IconButton
                    onClick={() => handleShowCustomer(row.id, row.companyname)}
                  >
                    <PeopleOutlineIcon />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Sensors">
                  <IconButton
                    onClick={() => handleShowSensor(row.id, row.companyname)}
                  >
                    <DeviceHubIcon />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Modify Company">
                  <IconButton
                    onClick={() => handleClickEditCompany(row)}

                  >
                    <EditIcon />
                  </IconButton>
                </Tooltip>
                {
                  (Cookies.get(Constant.COOKIE_ROLE) === "1") &&

                  <Tooltip title="Delete Company">
                    <IconButton
                      onClick={() => handleDelete(row.id, row.companyname)}
                    >
                      <DeleteOutlineIcon />
                    </IconButton>
                  </Tooltip>
                }

              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <TablePagination
        sx={{ marginBottom: "80px" }}
        rowsPerPageOptions={valuesPerPage}
        component="div"
        count={totalRows} // This is what your request should be returning in addition to the current page of rows.
        rowsPerPage={rowsPerPage}
        page={page}
        onPageChange={handleChangePage}
        onRowsPerPageChange={handleChangeRowsPerPage}
      />
      {/* </Grid> */}
      <Dialog
        maxWidth={"md"}
        open={contactOpen}
        onClose={handleCloseDialog}
        aria-labelledby="alert-dialog-title"
        aria-describedby="alert-dialog-description"
      >
        <DialogTitle id="alert-dialog-title">
          {"Contact information"}
        </DialogTitle>
        <DialogContent>
          <DialogContentText id="alert-dialog-description">
            {"Contact: "}{contact} <br />
            {"Phone: "}{contactPhone} <br />
            {"Email: "}{contactEmail} <br />
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleCloseDialog} autoFocus>
            Close
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        // maxWidth={"md"}
        open={addCompanyOpen}
        onClose={handleCloseDialog}
        aria-labelledby="alert-dialog-title"
        aria-describedby="alert-dialog-description"
      >
        <DialogTitle id="alert-dialog-title">
          {dialogForEdit ? 'Update Company' : 'Create Company'}
        </DialogTitle>
        <DialogContent>
          <Autocomplete
            freeSolo
            options={existingCompanyNames}
            inputValue={newCompanyName}
            onInputChange={(event, value) => {
              setNewCompanyName(value);
            }}
            renderOption={(props, option) => (
              <li {...props} key={option}>
                <Typography variant="body2" sx={{ flexGrow: 1 }}>
                  {option}
                </Typography>
                <Typography variant="caption" color="warning.main" sx={{ ml: 2 }}>
                  exists
                </Typography>
              </li>
            )}
            renderInput={(params) => (
              <TextField
                {...params}
                autoFocus
                margin="dense"
                id="name"
                label="Company name"
                fullWidth
                variant="standard"
                error={isDuplicateName}
                helperText={
                  isDuplicateName
                    ? 'Warning: this company name already exists'
                    : 'Matching existing companies will appear as tips while typing'
                }
              />
            )}
          />
          <TextField
            margin="dense"
            id="contact"
            value={newContact}
            onChange={handleCompanyContactChange}
            label="Contact"
            fullWidth
            variant="standard"
          />
          <TextField
            margin="dense"
            label="Address"
            value={newAddress}
            onChange={handleCompanyAddressChange}
            fullWidth
            variant="standard"
          />
          <TextField
            margin="dense"
            label="Phone"
            fullWidth
            value={newContactPhone}
            onChange={handleContactPhoneChange}
            variant="standard"
          />
          <TextField
            margin="dense"
            label="Email"
            fullWidth
            value={newContactEmail}
            onChange={handleContactEmailChange}
            variant="standard"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={handleCloseDialog}>Cancel</Button>
          <Button onClick={handleClickOK}>
            {dialogForEdit ? 'Update' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={dupConfirmOpen}
        onClose={() => setDupConfirmOpen(false)}
        aria-labelledby="dup-company-dialog-title"
        aria-describedby="dup-company-dialog-description"
      >
        <DialogTitle id="dup-company-dialog-title">
          Duplicate Company Warning
        </DialogTitle>
        <DialogContent>
          <DialogContentText id="dup-company-dialog-description">
            {`Company "${newCompanyName}" already exists. Are you sure you want to ${dialogForEdit ? 'save this duplicate name' : 'create a duplicate company'}?`}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDupConfirmOpen(false)} autoFocus>
            Cancel
          </Button>
          <Button color="warning" onClick={submitCompany}>
            {dialogForEdit ? 'Update Anyway' : 'Create Anyway'}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={confirmDOpen}
        onClose={handleCloseDialog}
        aria-labelledby="alert-dialog-title"
        aria-describedby="alert-dialog-description"
      >
        <DialogTitle id="alert-dialog-title">
          {"Confirm"}
        </DialogTitle>
        <DialogContent>

          <DialogContentText
          >
            {`Do you really want to delete ${deleteInfo}`}
          </DialogContentText>


        </DialogContent>
        <DialogActions>
          <Button onClick={handleCloseDialog}>Cancel</Button>
          <Button onClick={execDelete}>
            {"Delete"}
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
    </Paper>
  );
}
