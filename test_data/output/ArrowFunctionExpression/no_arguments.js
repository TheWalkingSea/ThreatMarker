var regularFunc = function (a, b) {
  var args = arguments;
  return args;
};

var result1 = regularFunc(1, 2, 3);
result1;

var outerFunc = function () {
  var outerArgs = arguments;
  var arrowFunc = () => {
    return outerArgs;
  };
  return arrowFunc();
};

var result2 = outerFunc(4, 5, 6);
result2;
