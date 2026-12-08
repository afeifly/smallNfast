import React, { Component } from 'react';
import * as d3 from 'd3';

import ExcalidrawColorDialog from '../../components/color/ExcalidrawColorDialog.jsx';
import { SystemEvent } from '../../util/SystemConstant';

class ChannelSetting extends Component {

  constructor() {
    super();
    this.state = {
      open: false,
      color: '#00ac86',
      visibleChecked: true,
      label: '',
    };

    this.channel = null;
  }

  handleClickOpen = (channel) => {
    this.channel = channel;
    this.setState({
      open: true,
      color: channel?.color || '#00ac86',
      visibleChecked: channel ? channel.visible !== false : true,
      label: channel?.name || channel?.description || '',
    });
  };

  handleClose = () => {
    this.setState({ open: false });
  };

  handleApply = (nextColor, nextVisible) => {
    if (!this.channel) {
      this.handleClose();
      return;
    }

    if (nextColor) {
      this.channel.color = nextColor;
    }
    this.channel.visible = Boolean(nextVisible);

    d3.select('#line-chart').dispatch(SystemEvent.UPDATE_CHANNEL_COLOR, {
      detail: {
        channelId: this.channel.id,
        color: nextColor,
        visible: this.channel.visible,
      },
    });

    this.handleClose();
  };

  render() {
    return (
      <ExcalidrawColorDialog
        open={this.state.open}
        color={this.state.color}
        label={this.state.label}
        showVisible={true}
        visible={this.state.visibleChecked}
        onClose={this.handleClose}
        onApply={this.handleApply}
      />
    );
  }
}

export default ChannelSetting;