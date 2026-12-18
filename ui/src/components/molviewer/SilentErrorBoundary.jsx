import React from 'react';

class SilentErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error) {
    // Update state to indicate an error occurred
    return { hasError: true };
  }

  componentDidCatch(error, errorInfo) {
    // Log error to console for debugging (optional)
    console.error("Error in MolViewer:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      // If an error occurs, render nothing (or customize as needed)
      return null;
    }
    return this.props.children;
  }
}

export default SilentErrorBoundary;
