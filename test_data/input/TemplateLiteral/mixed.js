// Template literal with mixed tainted and untainted expressions
var x = 5;
var y = 10;
var result = `x=${x}, y=${y}, z=${window.z}, sum=${x + y}`;
result;
