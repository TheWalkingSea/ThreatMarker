var obj = {
  value: 50,
  getValue: function () {
    return this.value;
  },
  arrowGetValue: () => {
    return this;
  }
};

var result1 = (obj.getValue(), 50);
var result2 = obj.arrowGetValue();
50;
result2;

var regularFunc = function () {
  var inner = () => {
    return this;
  };
  return inner();
};

var boundFunc = regularFunc;
var result2 = boundFunc();
result2;
