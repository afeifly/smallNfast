import React, { Component } from 'react';
import * as d3 from 'd3';
import $ from 'jquery';

import Tooltip from '@mui/material/Tooltip';
import IconButton from '@mui/material/IconButton';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import ListAltIcon from '@mui/icons-material/ListAlt';
import PrintIcon from '@mui/icons-material/Print';
import RangeIcon from '@mui/icons-material/DateRange';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import intl from "react-intl-universal";
import DeleteIcon from '@mui/icons-material/Delete';
import InsightsIcon from '@mui/icons-material/Insights';

import ChannelList from '../channel/ChannelList';
import LineChart from './LineChart';
import HeaderLegend from './HeaderLegend';
import YAxisSetting from './YAxisSetting';
import AnalyzeToolbar from './AnalyzeToolbar';
import LeakageBaselineOverlay from './LeakageBaselineOverlay';
import AnalyzeChartCanvas from './AnalyzeChartCanvas';
import AnalysisStore from '../../analysis/AnalysisStore.js';
import { SystemEvent } from '../../util/SystemConstant';
import ChartController from './ChartController';
import ChannelSetting from '../channel/ChannelSetting';
import TestAPI from '../../api/TestAPI';
import DataUtil from '../../util/DataUtil';
import Loading from '../../components/loading/Loading';
import TauriSutoAPI from '../../api/TauriSutoAPI';

import './css/GraphicView.css';

const isMonitorMode = () => TestAPI.getMode && TestAPI.getMode() === 'monitor';


class GraphicView extends Component {

  constructor() {
    super();
    this.channelListRef = React.createRef();
    this.graphicViewRef = React.createRef();
    this.lineChartRef = React.createRef();
    this.headerLegendRef = React.createRef();
    this.loadingRef = React.createRef();
    this.ySettingRef = React.createRef();
    this.channelSettingRef = React.createRef();
    this.state = {
      showYAxisSetting: false,
      showChannelSetting: false,
      dataType: isMonitorMode() ? 'Realtime' : 'History',
      denoisingChecked: true,
      noLoggingChannels: true,
      recentFilesOpen: false,
      recentFiles: [],
      shareMenuAnchorEl: null,
      canMovePrev: false,
      canMoveNext: false,
      // Phase 4: Opt-in Analyze Overlay state (hidden & inert until user runs analysis)
      hasAnalysis: false,
      analysisState: null,
      analyzeOverlayOpen: false,
      analyzeToolbarLayout: 'inline', // 'inline' | 'horizontal' | 'sidebar'
      analyzeViewMode: 'raw', // 'raw' | 'stack' | 'sorted' | 'compare'
      showAsFlow: false,
      showLeakageLine: false,
      compareMode: 'daily',
      compareChannelId: null,
      analyzeChannels: [],
      analyzeTimeStartMs: null,
      analyzeTimeStopMs: null,
    }

    this.chartController = new ChartController();
    this.chartController.datasourceMode = isMonitorMode() ? 'Realtime' : 'History';
    this.graphicView = null;
    this.channelListVisible = false;
  }

  render() {
    const { noLoggingChannels } = this.state;
    let actionButtonsEnabled = '';

    const buttonStyle = {
      paddingTop: 8,
      width: 40,
      height: 40,
      marginLeft: 4
    };

    const iconStyle = {
      fontSize: "24px"
    }

    let timeSelectorEnabled = true;

    if (this.chartController.datasourceMode === 'Realtime') {
      timeSelectorEnabled = false;
    }

    if (noLoggingChannels) {
      actionButtonsEnabled = 'disabled';
    }

    return (
      <div id="graphic-view-wrapper">
        <ChannelList ref={this.channelListRef} chartController={this.chartController} />

        <div className="graphic-view" ref={this.graphicViewRef}>
          <div className="app-window-title">
            <HeaderLegend 
              ref={this.headerLegendRef}
              chartController={this.chartController} 
            />

            <div className="window-title-right-area">

              {/* Previous page button */}
              {this.state.canMovePrev && (
                <Tooltip title={intl.get('PREVIOUS_PAGE')}>
                  <div>
                    <IconButton
                      aria-label="previous page"
                      onClick={this.movePrevPage}
                      style={buttonStyle}
                      disableRipple
                    >
                      <ChevronLeftIcon style={iconStyle} />
                    </IconButton>
                  </div>
                </Tooltip>
              )}

              {/* Next page button */}
              {this.state.canMoveNext && (
                <Tooltip title={intl.get('NEXT_PAGE')}>
                  <div>
                    <IconButton
                      aria-label="next page"
                      onClick={this.moveNextPage}
                      style={buttonStyle}
                      disableRipple
                    >
                      <ChevronRightIcon style={iconStyle} />
                    </IconButton>
                  </div>
                </Tooltip>
              )}

              {/* Inline Analyze Control Group inside window-title-right-area */}
              {!isMonitorMode() && this.state.hasAnalysis && this.state.analyzeOverlayOpen && this.state.analyzeToolbarLayout === 'inline' && this.renderAnalyzeToolbar()}

              {/* Analyze Overlay Toggle (ONLY visible in File Analyze mode when file has saved analysis) */}
              {!isMonitorMode() && this.state.hasAnalysis && (
                <Tooltip title={
                  this.state.analyzeOverlayOpen
                    ? (intl.get('GV_EXIT_ANALYZE_VIEW') || 'Return to Pure Graphic View')
                    : (intl.get('GV_OPEN_ANALYZE_VIEW') || 'Show Analysis Overlay')
                }>
                  <div>
                    <IconButton
                      aria-label="toggle analyze overlay"
                      className={`gv-analyze-toggle-btn ${this.state.analyzeOverlayOpen ? 'active' : ''}`}
                      onClick={this.toggleAnalyzeOverlay}
                      style={buttonStyle}
                      disabled={noLoggingChannels}
                      disableRipple
                    >
                      <InsightsIcon style={iconStyle} />
                      {!this.state.analyzeOverlayOpen && <span className="gv-analyze-toggle-dot" />}
                    </IconButton>
                  </div>
                </Tooltip>
              )}

              {/* Channel list button (hidden in specialized Analyze Canvas modes where its own legend/selector applies) */}
              {!(!isMonitorMode() && this.state.hasAnalysis && this.state.analyzeOverlayOpen && (this.state.analyzeViewMode !== 'raw' || this.state.showAsFlow)) && (
                <Tooltip title={intl.get('CHANNEL')}>
                  <div>
                    <IconButton onClick={() => this.switchChannelList()} style={buttonStyle}
                      disabled={noLoggingChannels}
                      disableRipple>
                      <ListAltIcon style={iconStyle} />
                    </IconButton>
                  </div>
                </Tooltip>
              )}

              {/* Time period button */}
              <Tooltip title={intl.get('TIME_PERIOD')}>
                <div>
                  <IconButton style={buttonStyle}
                    disabled={noLoggingChannels || !timeSelectorEnabled}
                    onClick={() => this.showOrHideTimePeriod()}
                    disableRipple>
                    <RangeIcon style={iconStyle} />
                  </IconButton>
                </div>
              </Tooltip>

              {/* Print button */}
              <Tooltip title={intl.get('PRINT')}>
                <div>
                  <IconButton style={buttonStyle}
                    disabled={noLoggingChannels}
                    onClick={this.printChart}
                    disableRipple>
                    <PrintIcon style={iconStyle} />
                  </IconButton>
                </div>
              </Tooltip>

            </div>

          </div>

          {(() => {
            const {
              hasAnalysis,
              analysisState,
              analyzeOverlayOpen,
              analyzeToolbarLayout,
              analyzeViewMode,
              showAsFlow,
              showLeakageLine,
              compareMode,
              compareChannelId,
              analyzeChannels,
            } = this.state;

            const isAnalyzeActive = !isMonitorMode() && hasAnalysis && analyzeOverlayOpen;
            const useAnalyzeCanvas = isAnalyzeActive && (analyzeViewMode !== 'raw' || showAsFlow);
            const canvasMode = analyzeViewMode === 'raw' && showAsFlow ? 'raw-flow' : analyzeViewMode;
            const flowUnit = analysisState?.airDeliveryUnit || 'm\u00B3/h';
            const leakThreshold = analysisState?.leakThreshold ?? 0;
            const hasElectricalCompressors = Boolean(analysisState?.compressors && analysisState.compressors.length > 0);

            const leakageOverlayNode = (isAnalyzeActive && !useAnalyzeCanvas && showLeakageLine)
              ? (
                <LeakageBaselineOverlay
                  chartController={this.chartController}
                  leakThreshold={leakThreshold}
                  flowUnit={flowUnit}
                  onChangeLeakThreshold={this.handleLeakThresholdDrag}
                />
              )
              : null;

            return (
              <div className={`gv-analyze-workspace layout-${analyzeToolbarLayout}`}>
                {isAnalyzeActive && analyzeToolbarLayout !== 'inline' && this.renderAnalyzeToolbar()}
                <div className="gv-analyze-chart-slot">
                  <LineChart
                    ref={this.lineChartRef}
                    chartController={this.chartController}
                    svgOverlay={leakageOverlayNode}
                  />
                  {useAnalyzeCanvas && (
                    <AnalyzeChartCanvas
                      mode={canvasMode}
                      analysisState={analysisState}
                      channels={analyzeChannels}
                      showAsFlow={showAsFlow}
                      showLeakageLine={showLeakageLine}
                      leakThreshold={leakThreshold}
                      onChangeLeakThreshold={this.handleLeakThresholdDrag}
                      compareMode={compareMode}
                      compareChannelId={compareChannelId}
                      startTimeMs={this.state.analyzeTimeStartMs}
                      stopTimeMs={this.state.analyzeTimeStopMs}
                    />
                  )}
                </div>
              </div>
            );
          })()}
          <Loading ref={this.loadingRef} />
          <YAxisSetting ref={this.ySettingRef} />
          <ChannelSetting ref={this.channelSettingRef} />

          <Dialog 
            maxWidth='xs' 
            fullWidth
            onClose={this.handleCloseRecentFiles} 
            open={this.state.recentFilesOpen}
            PaperProps={{
              style: {
                borderRadius: '16px',
                margin: '16px',
                maxWidth: '420px',
                width: 'calc(100% - 32px)',
                boxSizing: 'border-box'
              }
            }}
          >
            <DialogTitle className="dialog-title" onClose={this.handleCloseRecentFiles}>
              { intl.get('RECENT_CSD_FILES') }
            </DialogTitle>
            <DialogContent style={{ padding: '8px 16px' }}>
              <List style={{ width: '100%', maxHeight: '50vh', overflow: 'auto', boxSizing: 'border-box' }}>
                {this.state.recentFiles.map((file, idx) => (
                  <ListItem 
                    disablePadding 
                    key={idx}
                    secondaryAction={
                      <IconButton 
                        edge="end" 
                        aria-label="delete"
                        onClick={(e) => this.handleRemoveRecentFile(file, e)}
                        style={{ color: '#94a3b8' }}
                      >
                        <DeleteIcon />
                      </IconButton>
                    }
                  >
                    <ListItemButton onClick={() => this.loadRecentFile(file)}>
                      <ListItemText 
                        primary={file.name} 
                        secondary={file.path || (file.size ? `${(file.size / 1024 / 1024).toFixed(2)} MB` : '')} 
                        primaryTypographyProps={{ style: { fontWeight: 'bold', fontSize: '13px', wordBreak: 'break-all' } }}
                        secondaryTypographyProps={{ style: { fontSize: '11px', wordBreak: 'break-all' } }}
                      />
                    </ListItemButton>
                  </ListItem>
                ))}
              </List>
            </DialogContent>
            <DialogActions className="dialog-footer" style={{ flexWrap: 'wrap', gap: '8px', padding: '12px 16px' }}>
              <Button onClick={this.handleOpenNewCsd} color="primary" variant="contained">
                { intl.get('OPEN_NEW_CSD_FILE') }
              </Button>
              <Button onClick={this.handleCloseRecentFiles}>
                { intl.get('CANCEL') }
              </Button>
            </DialogActions>
          </Dialog>
        </div>
      </div>

    );
  }

  componentDidMount() {
    this.graphicView = d3.select(this.graphicViewRef.current);

    // Expose for Flutter/External control
    window.updateChannelData = (channelId, data) => {
      const channel = this.chartController.selectedChannels.find(c => c.id === channelId);
      if (channel) {
        // Mocking the structure expected by DataUtil.handleMeasurementData
        // The API returns [ { ... } ], so we expect 'data' to be that object
        DataUtil.handleMeasurementData(channel, data);
        d3.select('#line-chart').dispatch('changeTimePeriod');
      } else {
        console.warn('Channel not found:', channelId);
      }
    };

    // allow accessing controller
    window.chartController = this.chartController;

    // Initialize chartWidth from the actual DOM so the chart renders correctly
    // on the very first data load (before AxisSeries.reviseYAxisLayout runs).
    const wrapperWidth = $('#graphic-view-wrapper').width();
    if (wrapperWidth > 0) {
      // Approximate: full wrapper width minus left-margin for the Y-axis (~40px)
      this.chartController.setChartWidth(wrapperWidth - 40);
    }

    //Read current user settings
    this.getData();

    // In CSD mode: when a file is opened, switch chart to History mode spanning
    // the file's actual date range, then reload channel + measurement data.
    if (TestAPI.onFileLoaded) {
      this.fileLoadedUnsubscribe = TestAPI.onFileLoaded(() => {
        console.log('[GraphicView] File loaded — refreshing with correct time range...');
        this._applyCsdTimeRange();
        this.getData();
        if (!isMonitorMode()) {
          this.setState({ analyzeChannels: [], analyzeOverlayOpen: false }, () => {
            this.syncAnalysisStateFromStore(false);
          });
        }
      });
    }

    this.setPosition(0);
    this.initToggleButton(isMonitorMode() ? 'realtime' : 'history');

    d3.select(window).on('resize.updateChart', () => {
      let chartX = 0;
      const listWidth = $('.channel-list').width() || 280;

      if (this.channelListVisible) {
        chartX = listWidth;
      }

      const chartWidth = $('#graphic-view-wrapper').width() - chartX;
      this.graphicView.style('left', chartX + 'px')
        .style('width', chartWidth + 'px');
      this.lineChartRef.current.updateHeight();
      this.lineChartRef.current.setWidth(chartWidth);
    });

    //Change browser tabs, need to hand the timer of reading data
    d3.select('#App').on('checkTimer', () => {
      if (this.chartController.datasourceMode !== 'Realtime') {
        return;
      }

      if (document.visibilityState === 'hidden') {
        this.chartController.clearTimer();
      } else {
        this.chartController.startTimer();
      }
    });

    this.graphicView
      .on(SystemEvent.REFRESH_GRAPHIC_VIEW, () => {
        this.getData();
      })
      .on(SystemEvent.LOADING_DATA, () => {
        this.loadingRef.current.show();
      })
      .on(SystemEvent.LOADING_DATA_COMPLETED, () => {
        this.loadingRef.current.hide();
        this.lineChartRef.current.updateYAxis();
        if (this.lineChartRef.current && this.lineChartRef.current.SplineGroupRef.current) {
          this.lineChartRef.current.SplineGroupRef.current.drawAll();
        }
        this.checkPagingState();
      })
      .on(SystemEvent.NO_SELECTED_CHANNELS, () => {
        d3.select('.chart-placeholder').attr('data-status', 'active');
        this.loadingRef.current.hide();
      })
      .on(SystemEvent.CHANGE_SELECTED_CHANNELS, this.changeSelectedChannelsHandler)
      .on(SystemEvent.HIDE_CHANNEL_LIST, () => {
        this.setPosition(0);
      })
      .on(SystemEvent.SHOW_CHANNEL_LIST, () => {
        this.setPosition();
      })
      .on(SystemEvent.INIT_SELECTED_CHANNELS, () => {
        this.initData();
      })
      .on(SystemEvent.SHOW_YAXIS_SETTING, (event) => {
        const channel = event.detail;
        if (!channel) {
          return;
        }

        this.ySettingRef.current.handleClickOpen(channel);
      })
      .on(SystemEvent.CLOSE_YAXIS_SETTING, () => {
        this.setState({
          showYAxisSetting: false
        });
      })
      .on(SystemEvent.SHOW_CHANNEL_SETTING, (event) => {
        const channel = event.detail;
        if (!channel) {
          return;
        }

        this.channelSettingRef.current.handleClickOpen(channel);
      });
    d3.select('#line-chart')
      .on('changeTimePeriod.paging', this.handleTimePeriodSynced)
      .on('updateScaleActions.paging', this.checkPagingState);

    if (!isMonitorMode()) {
      this.syncAnalysisStateFromStore(true);
      this.analysisStoreUnsubscribe = AnalysisStore.subscribe(() => {
        this.syncAnalysisStateFromStore(false);
      });
    }
  }

  componentWillUnmount() {
    this.chartController.clearTimer();
    d3.select(window).on('resize.updateChart', null);
    d3.select('#App').on('checkTimer', null);
    d3.select('#line-chart')
      .on('changeTimePeriod.paging', null)
      .on('updateScaleActions.paging', null);
    if (this.fileLoadedUnsubscribe) {
      this.fileLoadedUnsubscribe();
    }
    if (this.analysisStoreUnsubscribe) {
      this.analysisStoreUnsubscribe();
    }
  }

  getActiveFileKey = () => {
    return (TestAPI.getLoadedFileName && TestAPI.getLoadedFileName()) || '';
  };

  renderAnalyzeToolbar = () => {
    const {
      analysisState,
      analyzeToolbarLayout,
      analyzeViewMode,
      showAsFlow,
      showLeakageLine,
      compareMode,
      compareChannelId,
      analyzeChannels,
    } = this.state;

    const flowUnit = analysisState?.airDeliveryUnit || 'm\u00B3/h';
    const leakThreshold = analysisState?.leakThreshold ?? 0;
    const hasElectricalCompressors = Boolean(analysisState?.compressors && analysisState.compressors.length > 0);

    return (
      <AnalyzeToolbar
        layout={analyzeToolbarLayout}
        viewMode={analyzeViewMode}
        onChangeViewMode={this.handleChangeAnalyzeViewMode}
        showAsFlow={showAsFlow}
        onToggleShowAsFlow={this.handleToggleShowAsFlow}
        showLeakageLine={showLeakageLine}
        onToggleLeakageLine={this.handleToggleLeakageLine}
        leakThreshold={leakThreshold}
        flowUnit={flowUnit}
        compareMode={compareMode}
        onChangeCompareMode={(m) => this.setState({ compareMode: m })}
        compareChannelId={compareChannelId}
        availableChannels={analyzeChannels.map((ch) => ({
          id: ch.channel_id,
          name: ch.full_channel_name || ch.logic_channel_description || `Channel ${ch.channel_id}`,
          unit: ch.unit_in_ascii || '',
        }))}
        onChangeCompareChannel={(id) => this.setState({ compareChannelId: id })}
        hasElectricalCompressors={hasElectricalCompressors}
        onClearAnalysis={this.handleClearAnalysis}
      />
    );
  };

  syncAnalysisStateFromStore = (checkPendingAction = false) => {
    const fileKey = this.getActiveFileKey();
    const has = Boolean(fileKey) && AnalysisStore.hasAnalysis(fileKey);
    const saved = has ? AnalysisStore.getAnalysisState(fileKey) : null;

    const nextPatch = {
      hasAnalysis: has,
      analysisState: saved,
    };

    if (!has) {
      nextPatch.analyzeOverlayOpen = false;
      nextPatch.analyzeViewMode = 'raw';
      nextPatch.showAsFlow = false;
      nextPatch.showLeakageLine = false;
    } else if (checkPendingAction) {
      const pending = AnalysisStore.consumePendingGraphicAction();
      if (pending && pending.openAnalyze) {
        nextPatch.analyzeOverlayOpen = true;
        nextPatch.analyzeViewMode = pending.viewMode || 'raw';
        nextPatch.showLeakageLine = Boolean(pending.openLeakage);
      }
    }

    this.setState(nextPatch, () => {
      if (has && this.state.analyzeChannels.length === 0) {
        this.loadAnalyzeChannelsMeta();
      }
      if (nextPatch.analyzeOverlayOpen) {
        this.scheduleLineChartRelayout();
      }
    });
  };

  loadAnalyzeChannelsMeta = () => {
    if (!TestAPI.getChannels) return;
    TestAPI.getChannels((res) => {
      const chs = res ? res.logging_chs || [] : [];
      const firstSelected = this.chartController?.selectedChannels?.[0]?.id ?? null;
      this.setState((prev) => ({
        analyzeChannels: chs,
        compareChannelId: prev.compareChannelId ?? firstSelected ?? (chs[0] ? chs[0].channel_id : null),
      }));
    });
  };

  scheduleLineChartRelayout = () => {
    setTimeout(() => {
      if (this.lineChartRef.current) {
        this.lineChartRef.current.updateHeight();
        const listWidth = $('.channel-list').width() || 280;
        const chartWidth = $('#graphic-view-wrapper').width() - (this.channelListVisible ? listWidth : 0);
        if (chartWidth > 0) {
          this.lineChartRef.current.setWidth(chartWidth);
        }
        if (this.chartController?.selectedChannels?.length > 0) {
          this.lineChartRef.current.updateYAxis();
          if (this.lineChartRef.current.SplineGroupRef?.current) {
            this.lineChartRef.current.SplineGroupRef.current.drawAll();
          }
        }
      }
    }, 40);
  };

  toggleAnalyzeOverlay = () => {
    const firstSelected = this.chartController?.selectedChannels?.[0]?.id ?? null;
    this.setState((prev) => {
      const nextOpen = !prev.analyzeOverlayOpen;
      if (nextOpen && prev.analyzeChannels.length === 0) {
        this.loadAnalyzeChannelsMeta();
      }
      return {
        analyzeOverlayOpen: nextOpen,
        compareChannelId: nextOpen ? (firstSelected ?? prev.compareChannelId) : prev.compareChannelId,
        ...(nextOpen ? {} : { analyzeViewMode: 'raw', showAsFlow: false, showLeakageLine: false }),
      };
    }, this.scheduleLineChartRelayout);
  };

  handleTimePeriodSynced = () => {
    this.checkPagingState();
    const tp = this.chartController?.timePeriod;
    if (tp && tp.start && tp.end) {
      const startMs = new Date(tp.start).getTime();
      const stopMs = new Date(tp.end).getTime();
      if (Number.isFinite(startMs) && Number.isFinite(stopMs) && stopMs > startMs) {
        this.setState({ analyzeTimeStartMs: startMs, analyzeTimeStopMs: stopMs });
      }
    }
  };

  closeChannelListIfOpen = () => {
    if (this.channelListVisible) {
      this.channelListVisible = false;
      this.setPosition(0);
    }
  };

  handleChangeAnalyzeViewMode = (mode) => {
    const enteringCanvas = mode !== 'raw' || this.state.showAsFlow;
    if (enteringCanvas) this.closeChannelListIfOpen();
    this.setState({ analyzeViewMode: mode }, () => {
      if (mode === 'raw' && !this.state.showAsFlow) {
        this.scheduleLineChartRelayout();
      }
    });
  };

  handleToggleShowAsFlow = () => {
    const comps = this.state.analysisState?.compressors || [];
    if (!this.state.showAsFlow && comps.length === 0) {
      if (window.showAppNotification) {
        window.showAppNotification(
          intl.get('GV_SHOW_AS_FLOW') || 'A/kW → Flow',
          intl.get('GV_NO_COMP_FOR_FLOW_TIP') || 'Configure compressor channels in the Analyze tab first.',
          'warning'
        );
      }
      return;
    }
    const nextShowAsFlow = !this.state.showAsFlow;
    if (nextShowAsFlow) this.closeChannelListIfOpen();
    this.setState({ showAsFlow: nextShowAsFlow }, () => {
      if (this.state.analyzeViewMode === 'raw' && !nextShowAsFlow) {
        this.scheduleLineChartRelayout();
      }
    });
  };

  handleToggleLeakageLine = () => {
    this.setState((prev) => ({ showLeakageLine: !prev.showLeakageLine }));
  };

  handleLeakThresholdDrag = (newVal) => {
    const fileKey = this.getActiveFileKey();
    if (!fileKey) return;
    AnalysisStore.setLeakThreshold(fileKey, newVal);
  };

  handleClearAnalysis = async () => {
    const fileKey = this.getActiveFileKey();
    if (!fileKey) return;

    let confirmed = true;
    if (typeof window !== 'undefined' && typeof window.showConfirmDialog === 'function') {
      confirmed = await window.showConfirmDialog(
        intl.get('GV_CLEAR_ANALYZE_CONFIRM_TITLE') || 'Clear Analysis Settings',
        intl.get('GV_CLEAR_ANALYZE_CONFIRM_MSG') || 'Clear saved compressor configurations and leakage baseline for this file and return to pure Graphic View?',
        {
          confirmText: intl.get('GV_CLEAR_ANALYZE') || 'Clear Settings',
          cancelText: intl.get('CANCEL') || 'Cancel',
          type: 'warning',
        }
      );
    }
    if (!confirmed) return;

    AnalysisStore.clearAnalysisState(fileKey);
    this.setState({
      hasAnalysis: false,
      analysisState: null,
      analyzeOverlayOpen: false,
      analyzeViewMode: 'raw',
      showAsFlow: false,
      showLeakageLine: false,
    }, this.scheduleLineChartRelayout);

    if (window.showAppNotification) {
      window.showAppNotification(
        intl.get('GV_CLEAR_ANALYZE_DONE_TITLE') || 'Analysis Cleared',
        intl.get('GV_CLEAR_ANALYZE_DONE_MSG') || 'Returned to pure Graphic View.',
        'info'
      );
    }
  };

  handleRemoveRecentFile = async (file, e) => {
    if (e) e.stopPropagation();
    if (TestAPI.removeRecentFile) {
      const updated = await TestAPI.removeRecentFile(file.name);
      this.setState({ recentFiles: updated });
    }
  };


  getUserSettingsHandler = (responseData) => {
    if (!responseData) {
      if (this.loadingRef.current) {
        this.loadingRef.current.hide();
      }
      return;
    }

    const result = responseData[0];

    if (!result) {
      if (this.channelListRef.current) {
        this.channelListRef.current.getData();
      }
      this.setState({
        noLoggingChannels: true
      }, this.checkPagingState);
      if (this.loadingRef.current) {
        this.loadingRef.current.hide();
      }
      return;
    }

    const displayChannelOption = result.display_channel_option;
    const displayChannels = {};

    let d, id, channelObj;
    for (let i = 0; i < displayChannelOption.length; i++) {
      d = displayChannelOption[i];
      id = d.channel_id.channel_id;
      channelObj = {
        id: id,
        color: d.color,
      };

      displayChannels[id] = channelObj;
    }

    //displayChannels is not {}
    if (Object.keys(displayChannels).length > 0) {
      this.setState({
        noLoggingChannels: false
      }, this.checkPagingState);
      this.chartController.setDisplayChannels(displayChannels);
    } else {
      if (this.lineChartRef.current) {
        this.lineChartRef.current.setNoLoggingChannels(true);
      }
      if (this.loadingRef.current) {
        this.loadingRef.current.hide();
      }
    }


    if (this.channelListRef.current) {
      this.channelListRef.current.getData();
    }
  };


  getData = () => {
    if (this.loadingRef.current) {
      this.loadingRef.current.show();
    }
    const username = localStorage.getItem('username');

    if (username) {
      TestAPI.getUserSettings(username, this.getUserSettingsHandler);
    } else {
      if (this.loadingRef.current) {
        this.loadingRef.current.hide();
      }
    }
  };


  initData = () => {
    const selectedChannels = this.chartController.selectedChannels;
    if (!selectedChannels) {
      this.loadingRef.current.hide();
      return;
    }

    if (this.chartController.datasourceMode === 'Realtime') {
      setTimeout(() => {
        //Scenario: switch to "History" mode in 5 seconds
        if (this.chartController.datasourceMode === 'Realtime') {
          this.chartController.startTimer();
        }
      }, 5000);
    }

    for (let i = 0; i < selectedChannels.length; i++) {
      const channel = selectedChannels[i];
      if (channel) {
        channel.dataLoading = true; //Set the status
        this.getMeasurementData(channel);
      }
    }
  }


  getMeasurementData(channel) {
    const interval = this.chartController.computeTableInterval();
    let startTime = this.chartController.timePeriod.start.getTime();
    let endTime = this.chartController.timePeriod.end.getTime();

    if (this.chartController.datasourceMode === 'Realtime') {
      endTime = this.chartController.timePeriod.now.getTime();
    }

    startTime += 3600000 * 8;
    endTime += 3600000 * 8;

    TestAPI.getMeasurementData(channel.id,
      startTime,
      endTime,
      interval,
      2,
      (responseData) => this.getMeasurementDataHandler(channel, responseData)
    );
  }


  getMeasurementDataHandler = (channel, responseData) => {
    channel.dataLoading = false;  //Reset the status
    if (responseData) {
      const result = responseData[0];
      DataUtil.handleMeasurementData(channel, result);
    }

    let allDone = true;  //All channels get data complete
    this.chartController.selectedChannels.forEach(d => {
      if (d.dataLoading) {
        allDone = false;
      }
    });

    if (allDone) {
      if (this.lineChartRef.current) {
        this.lineChartRef.current.changeSelectedChannelsHandler();

        // Force a layout pass so the chart uses the correct pixel width.
        // AxisSeries.reviseYAxisLayout() sets chartWidth only during its own
        // updateDisplay, which may not have run yet when channelWidth is still 0.
        // Calling setWidth() triggers updateDisplay on both AxisSeries and SplineGroup.
        const listWidth = $('.channel-list').width() || 280;
        const chartWidth = $('#graphic-view-wrapper').width() - (this.channelListVisible ? listWidth : 0);
        if (chartWidth > 0) {
          this.lineChartRef.current.setWidth(chartWidth);
        }
      }

      if (this.loadingRef.current) {
        this.loadingRef.current.hide();
      }
    }
  };


  setPosition = (x = null) => {
    let chartX = 0;
    let chartWidth = 0;
    const listWidth = $('.channel-list').width() || 280;

    if (x === null) {
      x = this.channelListVisible ? listWidth : 0;
    }

    if (x === 0) {
      chartX = x;
      this.channelListRef.current.hide();
    } else {
      chartX = listWidth;
      this.channelListRef.current.show();
    }

    chartWidth = $('#graphic-view-wrapper').width() - chartX;

    this.graphicView.style('left', x + 'px')
      .style('width', chartWidth + 'px');

    this.lineChartRef.current.setWidth(chartWidth);
  };



  switchDataSource = (type) => {
    this.loadingRef.current.show();
    this.initToggleButton(type);

    setTimeout(() => {
      if (type === 'realtime') {
        this.chartController.openRealtimeMode();
        this.lineChartRef.current.updateViewForRealtimeMode();
      } else {
        // if(this.chartController.displayChannels
        //   && this.chartController.displayChannels.length > 0) {
        //   this.refs.loading.show();
        // }

        this.chartController.openHistoryMode();
      }

      this.updateControlButtons(type);
    }, 350);
  }


  initToggleButton(type) {
    const currentBtn = $(`.toggle-button[data-type=${type}]`);
    if (!currentBtn || currentBtn.length === 0 || !currentBtn.position()) {
      return;
    }

    const x = Math.round(currentBtn.position().left);
    const w = Math.round(currentBtn.width()) + 62;

    $('.toggle-button').attr('data-status', '');
    currentBtn.attr('data-status', 'selected');

    $('.toggle-selected-mask')
      .attr('data-type', type)
      .css('width', w + 'px')
      .css('transform', `translateX(${x}px)`);
  }

  updateDenoisingSetting = (event) => {
    // const { chartController } = this.props;
    const checked = event.target.checked;

    this.chartController.denoising = checked;
    this.lineChartRef.current.updateDenoisingSetting();

    this.setState({
      denoisingChecked: checked,
    })
  };


  resetTimePeriod = () => {
    this.lineChartRef.current.resetTimePeriod();
  }


  showOrHideTimePeriod = () => {
    this.lineChartRef.current.showOrHideTimePeriod();
  };


  switchChannelList = () => {
    this.channelListVisible = !this.channelListVisible;
    this.setPosition();
  };


  /**
   * Switch the chart to History mode using the CSD file's actual time range.
   * Must be called before getData() so getMeasurementData() receives valid timestamps.
   */
  _applyCsdTimeRange = () => {
    if (!TestAPI.getFileTimeRange) return;
    const { start, stop } = TestAPI.getFileTimeRange();
    if (!start || !stop || stop <= start) return;

    const startDate = new Date(start);
    const stopDate  = new Date(stop);

    const cc = this.chartController;
    cc.datasourceMode = 'History';
    cc.denoising = true;
    clearInterval(cc.timer);

    // Replace the timePeriod used for data fetch and the X scale domain.
    // Also set the xScale range so it knows pixel boundaries before AxisSeries renders.
    cc.timePeriod = { start: startDate, end: stopDate };
    cc.historyTimeRange = { start: startDate, end: stopDate };
    const wrapperWidth = $('#graphic-view-wrapper').width();
    if (wrapperWidth > 0) {
      cc.xScale.range([0, wrapperWidth - 40]);
    }
    cc.xScale.domain([startDate, stopDate]);
    cc.timePeriods = [];
    cc.currentTimePeriodIndex = -1;

    // Dispatch changeTimePeriod so the X axis redraws immediately
    d3.select('#line-chart').dispatch('changeTimePeriod');

    // Update the toggle button UI to reflect History mode
    this.initToggleButton('history');
    this.checkPagingState();

    console.log(`[GraphicView] CSD time range: ${startDate.toISOString()} → ${stopDate.toISOString()}`);
  };


  openCsdFile = () => {
    const hasFs = !!(window.require && window.require('fs'));
    const hasFsa = !!(TestAPI && TestAPI.hasFSA);
    const recentFilesStr = localStorage.getItem('recentCsdFiles');
    const recentFiles = recentFilesStr ? JSON.parse(recentFilesStr) : [];

    if ((hasFs || hasFsa) && recentFiles.length > 0) {
      this.setState({
        recentFilesOpen: true,
        recentFiles
      });
    } else {
      if (TestAPI.openFile) {
        TestAPI.openFile();
      }
    }
  };

  loadRecentFile = async (file) => {
    this.setState({ recentFilesOpen: false });
    this.loadingRef.current.show();
    let success = false;
    let filePath = file.path;
    if (!filePath && TauriSutoAPI.isAvailable()) {
      try {
        const desktopList = await TauriSutoAPI.getRecentFiles();
        const found = desktopList.find(d => d.name === file.name || d.path?.endsWith(file.name));
        if (found?.path) filePath = found.path;
      } catch (e) {
        console.warn('Error querying desktop recent files in graphicview:', e);
      }
    }
    if (filePath && TestAPI.loadFileFromPath) {
      success = await TestAPI.loadFileFromPath(filePath);
    } else if (TestAPI.getHandleForFile && TestAPI.loadFileFromHandle) {
      const handle = await TestAPI.getHandleForFile(file.name);
      if (handle) {
        success = await TestAPI.loadFileFromHandle(handle);
      } else if (TauriSutoAPI.isAvailable() && TestAPI.openFile) {
        TestAPI.openFile();
      }
    } else if (TauriSutoAPI.isAvailable() && TestAPI.openFile) {
      TestAPI.openFile();
    }
    if (!success) {
      this.loadingRef.current.hide();
    }
  };

  handleOpenNewCsd = () => {
    this.setState({ recentFilesOpen: false });
    if (TestAPI.openFile) {
      TestAPI.openFile();
    }
  };

  handleCloseRecentFiles = () => {
    this.setState({ recentFilesOpen: false });
  };


  printChart = () => {
    this.lineChartRef.current.printChart();
  };

  handleShareClick = (event) => {
    this.setState({ shareMenuAnchorEl: event.currentTarget });
  };

  handleShareClose = () => {
    this.setState({ shareMenuAnchorEl: null });
  };

  handlePrintOption = () => {
    this.handleShareClose();
    this.printChart();
  };

  handleExportCsvOption = async () => {
    this.handleShareClose();
    if (!TestAPI.isFileLoaded || !TestAPI.isFileLoaded()) {
      window.showAppNotification(intl.get('APP_EXPORT_ABORTED') || "Export Aborted", intl.get('GV_NO_CSD_LOADED') || "No CSD file is currently loaded.", "warning");
      return;
    }
    this.loadingRef.current.showWithMessage(intl.get('APP_EXPORTING_CSV_PROGRESS', { pct: 0 }) || "Exporting to CSV... 0%");
    try {
      await TestAPI.exportAllChannelsToCsv((progress) => {
        const pct = Math.round(progress * 100);
        this.loadingRef.current.showWithMessage(intl.get('APP_EXPORTING_CSV_PROGRESS', { pct }) || `Exporting to CSV... ${pct}%`);
      });
    } catch (e) {
      console.error(e);
      window.showAppNotification(intl.get('APP_EXPORT_FAILED') || "Export Failed", (intl.get('GV_EXPORT_CSD_TO_CSV_FAILED') || "Failed to export CSD to CSV: ") + e.message, "error");
    } finally {
      this.loadingRef.current.hide();
    }
  };

  handleExportExcelOption = async () => {
    this.handleShareClose();
    if (!TestAPI.isFileLoaded || !TestAPI.isFileLoaded()) {
      window.showAppNotification(intl.get('APP_EXPORT_ABORTED') || "Export Aborted", intl.get('GV_NO_CSD_LOADED') || "No CSD file is currently loaded.", "warning");
      return;
    }
    this.loadingRef.current.showWithMessage(intl.get('APP_EXPORTING_EXCEL_PROGRESS', { pct: 0 }) || "Exporting to Excel... 0%");
    try {
      await TestAPI.exportAllChannelsToExcel((progress) => {
        const pct = Math.round(progress * 100);
        this.loadingRef.current.showWithMessage(intl.get('APP_EXPORTING_EXCEL_PROGRESS', { pct }) || `Exporting to Excel... ${pct}%`);
      });
    } catch (e) {
      console.error(e);
      window.showAppNotification(intl.get('APP_EXPORT_FAILED') || "Export Failed", (intl.get('GV_EXPORT_CSD_TO_EXCEL_FAILED') || "Failed to export CSD to Excel: ") + e.message, "error");
    } finally {
      this.loadingRef.current.hide();
    }
  };


  updateControlButtons = (type) => {
    this.setState({
      dataType: type
    });
  };


  changeSelectedChannelsHandler = () => {
    const { selectedChannels } = this.chartController;
    if (selectedChannels && selectedChannels.length === 0) {
      this.setState({
        noLoggingChannels: true
      }, this.checkPagingState);
    } else {
      this.setState({
        noLoggingChannels: false
      }, this.checkPagingState);
    }

    if (this.headerLegendRef && this.headerLegendRef.current) {
      this.headerLegendRef.current.updateChannels(selectedChannels);
    }

    if (this.lineChartRef && this.lineChartRef.current) {
      this.lineChartRef.current.changeSelectedChannelsHandler();
    }
  };

  getDataTimeBounds = () => {
    let minStart = null;
    let maxEnd = null;

    if (TestAPI.getFileTimeRange) {
      const range = TestAPI.getFileTimeRange();
      if (range && Number.isFinite(range.start) && Number.isFinite(range.stop) && range.stop > range.start) {
        minStart = range.start;
        maxEnd = range.stop;
      }
    }

    if (minStart === null && this.chartController && this.chartController.historyTimeRange) {
      const { start, end } = this.chartController.historyTimeRange;
      const hStart = start ? new Date(start).getTime() : NaN;
      const hEnd = end ? new Date(end).getTime() : NaN;
      if (Number.isFinite(hStart) && Number.isFinite(hEnd) && hEnd > hStart) {
        minStart = hStart;
        maxEnd = hEnd;
      }
    }

    if (minStart === null || maxEnd === null || maxEnd <= minStart) {
      return null;
    }
    return { minStart, maxEnd };
  };

  checkPagingState = () => {
    const cc = this.chartController;
    if (!cc || !cc.timePeriod || !cc.timePeriod.start || !cc.timePeriod.end) {
      if (this.state.canMovePrev || this.state.canMoveNext) {
        this.setState({ canMovePrev: false, canMoveNext: false });
      }
      return;
    }

    if (this.state.noLoggingChannels && (!cc.selectedChannels || cc.selectedChannels.length === 0)) {
      if (this.state.canMovePrev || this.state.canMoveNext) {
        this.setState({ canMovePrev: false, canMoveNext: false });
      }
      return;
    }

    const bounds = this.getDataTimeBounds();
    if (!bounds) {
      if (this.state.canMovePrev || this.state.canMoveNext) {
        this.setState({ canMovePrev: false, canMoveNext: false });
      }
      return;
    }

    const currentStart = new Date(cc.timePeriod.start).getTime();
    const currentEnd = new Date(cc.timePeriod.end).getTime();
    if (!Number.isFinite(currentStart) || !Number.isFinite(currentEnd) || currentEnd <= currentStart) {
      if (this.state.canMovePrev || this.state.canMoveNext) {
        this.setState({ canMovePrev: false, canMoveNext: false });
      }
      return;
    }

    const THRESHOLD = 500;
    const canMovePrev = currentStart > bounds.minStart + THRESHOLD;
    const canMoveNext = currentEnd < bounds.maxEnd - THRESHOLD;

    if (canMovePrev !== this.state.canMovePrev || canMoveNext !== this.state.canMoveNext) {
      this.setState({ canMovePrev, canMoveNext });
    }
  };

  movePrevPage = () => {
    const { chartController } = this;
    if (!chartController || !chartController.timePeriod) return;
    const currentStart = new Date(chartController.timePeriod.start).getTime();
    const currentEnd = new Date(chartController.timePeriod.end).getTime();
    const duration = currentEnd - currentStart;
    if (duration <= 0) return;

    const bounds = this.getDataTimeBounds();
    if (!bounds) return;

    let newStart = currentStart - duration;
    let newEnd = currentEnd - duration;
    if (newStart < bounds.minStart) {
      newStart = bounds.minStart;
      newEnd = Math.min(bounds.maxEnd, newStart + duration);
    }

    this.applyNewTimePeriod(newStart, newEnd);
  };

  moveNextPage = () => {
    const { chartController } = this;
    if (!chartController || !chartController.timePeriod) return;
    const currentStart = new Date(chartController.timePeriod.start).getTime();
    const currentEnd = new Date(chartController.timePeriod.end).getTime();
    const duration = currentEnd - currentStart;
    if (duration <= 0) return;

    const bounds = this.getDataTimeBounds();
    if (!bounds) return;

    let newEnd = currentEnd + duration;
    let newStart = currentStart + duration;
    if (newEnd > bounds.maxEnd) {
      newEnd = bounds.maxEnd;
      newStart = Math.max(bounds.minStart, newEnd - duration);
    }

    this.applyNewTimePeriod(newStart, newEnd);
  };

  applyNewTimePeriod = (newStart, newEnd) => {
    const startDate = new Date(newStart);
    const endDate = new Date(newEnd);

    this.chartController.timePeriod = { start: startDate, end: endDate };
    if (this.chartController.xScale) {
      this.chartController.xScale.domain([startDate, endDate]);
    }

    d3.select('#line-chart').dispatch('changeTimePeriod');
    d3.select('.graphic-view').dispatch(SystemEvent.LOADING_DATA);
    this.checkPagingState();
  };

}


export default GraphicView;
