import React, { useEffect, useState } from 'react';
import { render, Text, useApp, useInput } from 'ink';

function Chooser() {
  const [choice, setChoice] = useState(0);
  const { exit } = useApp();
  useInput((input, key) => {
    if (key.downArrow || input === 'j') setChoice(1);
    if (key.return) {
      console.log(`selected:${choice === 0 ? 'first' : 'second'}`);
      exit();
    }
  });
  useEffect(() => { console.log('input-ready'); }, []);
  return <Text>{choice === 0 ? '> first' : '> second'}</Text>;
}

render(<Chooser />);
