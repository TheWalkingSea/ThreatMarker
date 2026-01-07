// Template literal with mixed tainted and untainted expressions
var x = 5;
var y = 10;
var result = `x=5, y=10, z=${window.z}, sum=15`;
result;
